import 'server-only';
import crypto from 'node:crypto';

function decodificar(b64: string, nome: string): Buffer {
  const k = Buffer.from(b64.trim(), 'base64');
  if (k.length !== 32) throw new Error(`${nome} deve ter 32 bytes em base64 (npm run gerar-chave)`);
  return k;
}

function chaveMestra(): Buffer {
  const b64 = process.env.APP_MASTER_KEY;
  if (b64) return decodificar(b64, 'APP_MASTER_KEY');
  if (process.env.NODE_ENV === 'production') throw new Error('APP_MASTER_KEY obrigatória em produção');
  console.warn('[aviso] APP_MASTER_KEY não definida: usando chave de desenvolvimento fixa (NÃO use em produção).');
  return crypto.createHash('sha256').update('chave-dev-farmacia').digest();
}

/** Identificador público e curto de uma chave-mestra (não revela a chave). */
export const idDaChave = (k: Buffer) => crypto.createHash('sha256').update('nf-kid').update(k).digest('hex').slice(0, 8);
const derivarDe = (mestra: Buffer, finalidade: string) => Buffer.from(crypto.hkdfSync('sha256', mestra, Buffer.alloc(0), finalidade, 32));

export type ChaveVersao = { id: string; dados: Buffer; indice: Buffer; auditoria: Buffer };
const versao = (mestra: Buffer): ChaveVersao => ({
  id: idDaChave(mestra),
  dados: derivarDe(mestra, 'cifra-dados-pessoais'),
  indice: derivarDe(mestra, 'indice-cpf'),
  auditoria: derivarDe(mestra, 'auditoria-hmac'),
});

/**
 * Chaveiro: a chave ATUAL (APP_MASTER_KEY) cifra tudo que é gravado; as ANTIGAS
 * (APP_MASTER_KEYS_ANTIGAS, separadas por vírgula) só servem para abrir o que já estava gravado.
 * Rotação: veja docs/ROTACAO-DE-CHAVES.md (scripts/recifrar.ts regrava tudo com a chave atual).
 */
const mestra = chaveMestra();
const atual = versao(mestra);
const antigas = (process.env.APP_MASTER_KEYS_ANTIGAS ?? '')
  .split(',').map((s) => s.trim()).filter(Boolean)
  .map((b64, i) => versao(decodificar(b64, `APP_MASTER_KEYS_ANTIGAS[${i}]`)))
  .filter((v) => v.id !== atual.id);

export const chaveiro = {
  atual,
  todas: [atual, ...antigas] as const,
  porId: (id: string) => [atual, ...antigas].find((v) => v.id === id) ?? null,
};

export const config = {
  producao: process.env.NODE_ENV === 'production',
  chaves: {
    dados: atual.dados,
    indice: atual.indice,
    webhook: derivarDe(mestra, 'webhook-pagamento'),
    /** Assina a trilha de auditoria: sem a chave-mestra ninguém recalcula a cadeia depois de adulterar o banco */
    auditoria: atual.auditoria,
  },
  sessaoDias: 30,
  fidelidade: {
    pontosPorReal: 1,
    /** 100 pontos = R$ 5,00 */
    centavosPorPonto: 5,
    validadeMeses: 12,
    resgateMinimo: 100,
  },
  frete: {
    gratisAcimaDe: 9900,
  },
  anvisa: {
    validadeReceitaComumDias: 30,
    validadeReceitaAntimicrobianoDias: 10,
  },
};
