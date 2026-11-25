import 'server-only';
import crypto from 'node:crypto';
import { config, chaveiro, type ChaveVersao } from './config';

/*
 * AES-256-GCM (confidencialidade + integridade) com chaveiro versionado.
 *  Texto:  v2.<idChave>.<iv>.<tag>.<dados>   (base64url) — formato atual
 *          v1.<iv>.<tag>.<dados>             — legado (sem id): testa as chaves do chaveiro
 *  Bytes:  'NF' 0x02 <idChave 4 bytes> <iv 12> <tag 16> <dados> — atual
 *          <iv 12> <tag 16> <dados>                            — legado
 */

function abrir(chave: Buffer, iv: Buffer, tag: Buffer, dados: Buffer) {
  const d = crypto.createDecipheriv('aes-256-gcm', chave, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(dados), d.final()]);
}

function tentarTodas(fn: (v: ChaveVersao) => Buffer): Buffer {
  let erro: unknown;
  for (const v of chaveiro.todas) {
    try { return fn(v); } catch (e) { erro = e; }
  }
  throw erro ?? new Error('Nenhuma chave conseguiu decifrar');
}

export function cifrar(texto: string): string {
  const v = chaveiro.atual;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', v.dados, iv);
  const dados = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return ['v2', v.id, iv.toString('base64url'), c.getAuthTag().toString('base64url'), dados.toString('base64url')].join('.');
}

export function decifrar(cifrado: string | null | undefined): string | null {
  if (!cifrado) return null;
  const p = cifrado.split('.');
  const b = (s: string) => Buffer.from(s, 'base64url');
  if (p[0] === 'v2' && p.length === 5) {
    const v = chaveiro.porId(p[1]);
    if (!v) throw new Error(`Chave ${p[1]} não está no chaveiro (falta em APP_MASTER_KEYS_ANTIGAS?)`);
    return abrir(v.dados, b(p[2]), b(p[3]), b(p[4])).toString('utf8');
  }
  if (p[0] === 'v1' && p.length === 4) return tentarTodas((v) => abrir(v.dados, b(p[1]), b(p[2]), b(p[3]))).toString('utf8');
  throw new Error('Formato de cifra desconhecido');
}

/** Id da chave que cifrou o texto (null = legado v1 ou não cifrado). Usado na rotação. */
export const idChaveDe = (cifrado: string) => (cifrado.startsWith('v2.') ? cifrado.split('.')[1] : null);

const MAGICO = Buffer.from([0x4e, 0x46, 0x02]);
export function cifrarBytes(bytes: Buffer): Buffer {
  const v = chaveiro.atual;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', v.dados, iv);
  const dados = Buffer.concat([c.update(bytes), c.final()]);
  return Buffer.concat([MAGICO, Buffer.from(v.id, 'hex'), iv, c.getAuthTag(), dados]);
}

export function decifrarBytes(buf: Buffer | Uint8Array): Buffer {
  const b = Buffer.from(buf);
  if (b.subarray(0, 3).equals(MAGICO)) {
    const id = b.subarray(3, 7).toString('hex');
    const v = chaveiro.porId(id);
    if (!v) throw new Error(`Chave ${id} não está no chaveiro`);
    return abrir(v.dados, b.subarray(7, 19), b.subarray(19, 35), b.subarray(35));
  }
  return tentarTodas((v) => abrir(v.dados, b.subarray(0, 12), b.subarray(12, 28), b.subarray(28)));
}

export const bytesComChaveAtual = (buf: Buffer | Uint8Array) => {
  const b = Buffer.from(buf);
  return b.subarray(0, 3).equals(MAGICO) && b.subarray(3, 7).toString('hex') === chaveiro.atual.id;
};

/** Hash determinístico com chave (permite busca por CPF sem guardá-lo em claro). */
export const indiceCpf = (cpf: string) => crypto.createHmac('sha256', config.chaves.indice).update(cpf.replace(/\D/g, '')).digest('hex');

/** Índice de telefone: só dígitos, sem o DDI 55 — "98 99999-0000" e "5598999990000" batem. */
export const normalizarTelefoneIndice = (t: string) => {
  const d = t.replace(/\D/g, '');
  return (d.length === 12 || d.length === 13) && d.startsWith('55') ? d.slice(2) : d;
};
export const indiceTelefone = (t: string) => crypto.createHmac('sha256', config.chaves.indice).update(`tel:${normalizarTelefoneIndice(t)}`).digest('hex');

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const tokenAleatorio = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// scrypt (memory-hard) para senhas
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashSenha(senha: string): string {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(senha, sal, 64, SCRYPT);
  return `scrypt$${sal.toString('base64url')}$${h.toString('base64url')}`;
}
export function verificarSenha(senha: string, armazenado: string): boolean {
  const [alg, sal, h] = armazenado.split('$');
  if (alg !== 'scrypt' || !sal || !h) return false;
  const esperado = Buffer.from(h, 'base64url');
  const calc = crypto.scryptSync(senha, Buffer.from(sal, 'base64url'), esperado.length, SCRYPT);
  return crypto.timingSafeEqual(esperado, calc);
}

export const hmacHex = (chave: Buffer, corpo: string | Buffer) => crypto.createHmac('sha256', chave).update(corpo).digest('hex');
export function compararSeguro(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
