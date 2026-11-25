// Confere um banco RESTAURADO contra o manifesto do backup. Sai com código 1 se qualquer coisa divergir.
//   node scripts/conferir-restauracao.mjs <url-do-banco-restaurado> <manifesto.json>
// Verifica: todas as tabelas existem, contagem de linhas idêntica, mesmas migrações, mesmo último
// registro da auditoria e travas de imutabilidade presentes.
import pg from 'pg';
import fs from 'node:fs';

const [urlBruta, arquivo] = process.argv.slice(2);
if (!urlBruta || !arquivo) { console.error('Uso: node scripts/conferir-restauracao.mjs <url> <manifesto.json>'); process.exit(2); }
const m = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
const url = new URL(urlBruta);
const schema = url.searchParams.get('schema') || m.schema;
url.searchParams.delete('schema');
const cli = new pg.Client({ connectionString: url.toString() });
await cli.connect();
const id = (s) => '"' + s.replace(/"/g, '""') + '"';
const falhas = [];

const { rows: tabs } = await cli.query('SELECT tablename FROM pg_tables WHERE schemaname = $1', [schema]);
const existentes = new Set(tabs.map((t) => t.tablename));
for (const [tabela, esperado] of Object.entries(m.contagens)) {
  if (!existentes.has(tabela)) { falhas.push(`tabela ausente: ${tabela}`); continue; }
  const { rows: [{ n }] } = await cli.query(`SELECT count(*)::bigint AS n FROM ${id(schema)}.${id(tabela)}`);
  if (Number(n) !== esperado) falhas.push(`${tabela}: ${n} linhas, esperado ${esperado}`);
}
if (existentes.has('_prisma_migrations')) {
  const { rows } = await cli.query(`SELECT migration_name FROM ${id(schema)}."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`);
  if (JSON.stringify(rows.map((r) => r.migration_name)) !== JSON.stringify(m.migracoes)) falhas.push('migrações aplicadas diferem do backup');
}
if (m.ultimaAuditoria) {
  const { rows: [u] } = await cli.query(`SELECT seq, hash FROM ${id(schema)}."Auditoria" ORDER BY seq DESC LIMIT 1`);
  if (!u || u.seq !== m.ultimaAuditoria.seq || u.hash !== m.ultimaAuditoria.hash) falhas.push('último registro da auditoria difere do backup');
}
const { rows: [{ t }] } = await cli.query(`SELECT count(*) AS t FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND g.tgname IN ('auditoria_sem_update','auditoria_sem_truncate','escrituracao_sem_delete','escrituracao_so_transmissao')`, [schema]);
if (existentes.has('Auditoria') && Number(t) !== 4) falhas.push(`travas de imutabilidade: ${t} de 4 presentes`);
await cli.end();

const total = Object.values(m.contagens).reduce((a, b) => a + b, 0);
if (falhas.length) {
  console.error(`✗ Restauração NÃO confere com o backup de ${m.geradoEm}:\n  - ${falhas.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✓ Restauração confere: ${Object.keys(m.contagens).length} tabelas, ${total} linhas, ${m.migracoes.length} migrações, auditoria até #${m.ultimaAuditoria?.seq ?? 0} (backup de ${m.geradoEm})`);
