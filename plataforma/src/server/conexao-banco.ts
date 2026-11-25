// Montagem da conexão com o PostgreSQL (sem efeitos colaterais: usada pelo site, seed e scripts).
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';

/** Certificado da autoridade do banco (PEM puro ou em base64), para VERIFICAR a identidade do servidor. */
function certificadoCa(): string | undefined {
  const bruto = process.env.DATABASE_CA_CERT?.trim();
  if (!bruto) return undefined;
  return bruto.includes('BEGIN CERTIFICATE') ? bruto.replace(/\\n/g, '\n') : Buffer.from(bruto, 'base64').toString('utf8');
}

export type ModoTls = 'verificado' | 'sem-verificacao' | 'desligado';

/**
 * TLS do banco:
 *  - com DATABASE_CA_CERT → criptografado E com o certificado do servidor verificado (protege contra
 *    interceptação). É o modo exigido em produção — no Supabase, baixe o CA em Settings › Database › SSL.
 *  - remoto sem o CA → criptografado sem verificar (compatibilidade; aparece como pendência na Saúde do sistema).
 *  - banco local de desenvolvimento → sem TLS.
 */
export function configuracaoTls(host: string): { ssl: false | { ca?: string; rejectUnauthorized: boolean }; modo: ModoTls } {
  const ca = certificadoCa();
  if (ca) return { ssl: { ca, rejectUnauthorized: true }, modo: 'verificado' };
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (process.env.DATABASE_SSL === 'verify') return { ssl: { rejectUnauthorized: true }, modo: 'verificado' };
  if (process.env.DATABASE_SSL === 'disable') return { ssl: false, modo: 'desligado' };
  if (local && process.env.DATABASE_SSL !== 'require') return { ssl: false, modo: 'desligado' };
  return { ssl: { rejectUnauthorized: false }, modo: 'sem-verificacao' };
}

/**
 * Cria o PrismaClient a partir de uma URL. Em produção (Supabase), DATABASE_URL aponta para o pooler em
 * modo transação (porta 6543) com o usuário exclusivo da farmácia e `?schema=newfarma`.
 */
export function novoPrisma(url: string, opcoes: { nomeApp?: string; max?: number } = {}) {
  const u = new URL(url);
  const schema = u.searchParams.get('schema') ?? undefined;
  u.searchParams.delete('schema');
  for (const p of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) u.searchParams.delete(p); // TLS é decidido abaixo
  const supabase = u.hostname.endsWith('supabase.com') || u.hostname.endsWith('supabase.co');
  const tls = configuracaoTls(u.hostname);
  const cliente = new PrismaClient({
    adapter: new PrismaPg(
      { connectionString: u.toString(), max: opcoes.max ?? Number(process.env.DB_POOL_MAX || (supabase ? 5 : 10)), ssl: tls.ssl, application_name: opcoes.nomeApp ?? 'newfarma-app' },
      { schema },
    ),
  });
  return { cliente, tls: tls.modo };
}
