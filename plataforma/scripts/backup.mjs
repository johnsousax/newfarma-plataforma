// Backup consistente do banco + manifesto para conferir a restauração.
//
//   node scripts/backup.mjs <arquivo.dump>              → pg_dump (formato custom) + <arquivo.dump>.manifesto.json
//   node scripts/backup.mjs --so-manifesto <saida.json> → só o manifesto (testes e conferência pontual)
//
// Usa BACKUP_DATABASE_URL (conexão DIRETA/sessão, porta 5432 no Supabase — o pooler em modo transação
// não exporta snapshot) ou DATABASE_URL_MIGRACAO. O manifesto (contagem de linhas de cada tabela, último
// registro da auditoria, migrações aplicadas) é lido no MESMO snapshot que o pg_dump usa, então a
// conferência da restauração é exata mesmo com o site recebendo pedidos durante o backup.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

const args = process.argv.slice(2);
const soManifesto = args[0] === '--so-manifesto';
const saida = soManifesto ? args[1] : args[0];
if (!saida) { console.error('Uso: node scripts/backup.mjs <arquivo.dump> | --so-manifesto <saida.json>'); process.exit(2); }

const bruta = process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL_MIGRACAO || process.env.DATABASE_URL;
const url = new URL(bruta);
const schema = url.searchParams.get('schema') || 'public';
url.searchParams.delete('schema');
const remoto = !['localhost', '127.0.0.1', '::1'].includes(url.hostname);
const ca = process.env.DATABASE_CA_CERT?.trim();
const ssl = ca ? { ca: ca.includes('BEGIN') ? ca.replace(/\\n/g, '\n') : Buffer.from(ca, 'base64').toString(), rejectUnauthorized: true } : remoto ? { rejectUnauthorized: false } : false;

const cli = new pg.Client({ connectionString: url.toString(), ssl, application_name: 'newfarma-backup' });
await cli.connect();
await cli.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
const { rows: [{ snap }] } = await cli.query('SELECT pg_export_snapshot() AS snap');

const id = (s) => '"' + s.replace(/"/g, '""') + '"';
const { rows: tabs } = await cli.query('SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename', [schema]);
const contagens = {};
for (const { tablename } of tabs) {
  const { rows: [{ n }] } = await cli.query(`SELECT count(*)::bigint AS n FROM ${id(schema)}.${id(tablename)}`);
  contagens[tablename] = Number(n);
}
const ultimaAuditoria = tabs.some((t) => t.tablename === 'Auditoria')
  ? (await cli.query(`SELECT seq, hash FROM ${id(schema)}."Auditoria" ORDER BY seq DESC LIMIT 1`)).rows[0] ?? null
  : null;
const migracoes = tabs.some((t) => t.tablename === '_prisma_migrations')
  ? (await cli.query(`SELECT migration_name FROM ${id(schema)}."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`)).rows.map((r) => r.migration_name)
  : [];
const { rows: [{ versao }] } = await cli.query('SHOW server_version');

const manifesto = { geradoEm: new Date().toISOString(), schema, versaoServidor: versao, snapshot: snap, contagens, ultimaAuditoria, migracoes };

if (!soManifesto) {
  // pg_dump lê o MESMO snapshot (a transação acima precisa ficar aberta até ele terminar)
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
  const dumpArgs = ['--format=custom', '--compress=6', '--no-owner', '--no-privileges', `--snapshot=${snap}`, `--schema=${schema}`,
    `--host=${url.hostname}`, `--port=${url.port || 5432}`, `--username=${decodeURIComponent(url.username)}`, `--dbname=${url.pathname.slice(1)}`, `--file=${saida}`];
  if (ssl) env.PGSSLMODE = ca ? 'verify-full' : 'require';
  if (ca) { fs.writeFileSync(`${saida}.ca.pem`, ssl.ca); env.PGSSLROOTCERT = `${saida}.ca.pem`; }
  const codigo = await new Promise((ok) => spawn('pg_dump', dumpArgs, { env, stdio: 'inherit' }).on('close', ok));
  if (ca) fs.rmSync(`${saida}.ca.pem`, { force: true });
  if (codigo !== 0) { await cli.query('ROLLBACK'); await cli.end(); console.error(`pg_dump falhou (código ${codigo})`); process.exit(1); }
  manifesto.arquivo = { nome: saida.split(/[\\/]/).pop(), bytes: fs.statSync(saida).size, sha256: crypto.createHash('sha256').update(fs.readFileSync(saida)).digest('hex') };
}

await cli.query('COMMIT');
await cli.end();
const destino = soManifesto ? saida : `${saida}.manifesto.json`;
fs.writeFileSync(destino, JSON.stringify(manifesto, null, 2));
const linhas = Object.values(contagens).reduce((a, b) => a + b, 0);
console.log(`✓ ${soManifesto ? 'Manifesto' : 'Backup'} do schema "${schema}": ${tabs.length} tabelas, ${linhas} linhas, auditoria até #${ultimaAuditoria?.seq ?? 0} → ${destino}`);
