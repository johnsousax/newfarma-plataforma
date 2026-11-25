import 'server-only';
import type { PrismaClient } from '@/generated/prisma/client';
import { novoPrisma, type ModoTls } from './conexao-banco';
import { comCifraDeCampos } from './cifra-campos';

export { configuracaoTls, type ModoTls } from './conexao-banco';

// Uma única instância por processo (o hot reload do Next recria módulos em dev).
const global = globalThis as unknown as { __prisma?: PrismaClient; __tlsBanco?: ModoTls };

function criar() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL não definida. Copie .env.example para .env.');
  const { cliente, tls } = novoPrisma(url);
  global.__tlsBanco = tls;
  if (tls === 'sem-verificacao' && process.env.NODE_ENV === 'production') {
    console.warn('[seguranca] Conexão com o banco SEM verificação de certificado. Defina DATABASE_CA_CERT (docs/SEGURANCA-BANCO.md).');
  }
  // Dados pessoais cifrados de forma transparente (src/server/cifra-campos.ts)
  return comCifraDeCampos(cliente);
}

export const db = global.__prisma ?? criar();
if (process.env.NODE_ENV !== 'production') global.__prisma = db;

export const modoTlsBanco = (): ModoTls => global.__tlsBanco ?? 'desligado';

export type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
