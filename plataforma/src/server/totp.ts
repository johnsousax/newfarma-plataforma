import 'server-only';
import crypto from 'node:crypto';

/*
 * TOTP (RFC 6238 / RFC 4226): códigos de 6 dígitos a cada 30 s, compatível com Google Authenticator,
 * Microsoft Authenticator, Authy, 1Password etc. Implementado com o crypto nativo do Node.
 */
const PASSO = 30;
const DIGITOS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Buffer): string {
  let bits = 0, valor = 0, out = '';
  for (const b of buf) {
    valor = (valor << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(valor >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(valor << (5 - bits)) & 31];
  return out;
}

export function deBase32(s: string): Buffer {
  const limpo = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, valor = 0;
  const out: number[] = [];
  for (const c of limpo) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('Segredo base32 inválido');
    valor = (valor << 5) | i; bits += 5;
    if (bits >= 8) { out.push((valor >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Segredo novo de 160 bits (recomendação da RFC 4226), em base32. */
export const novoSegredo = () => base32(crypto.randomBytes(20));

export const passoAtual = (agora = Date.now()) => Math.floor(agora / 1000 / PASSO);

export function codigoNoPasso(segredo: string, passo: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(passo));
  const h = crypto.createHmac('sha1', deBase32(segredo)).update(contador).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITOS).padStart(DIGITOS, '0');
}

/**
 * Confere um código aceitando 1 passo de tolerância (relógio do celular adiantado/atrasado).
 * Devolve o passo usado (para impedir reuso do mesmo código) ou null.
 */
export function verificarCodigo(segredo: string, codigo: string, ultimoPassoUsado?: number | null, agora = Date.now()): number | null {
  const c = codigo.replace(/\D/g, '');
  if (c.length !== DIGITOS) return null;
  const base = passoAtual(agora);
  for (const d of [0, -1, 1]) {
    const p = base + d;
    if (ultimoPassoUsado != null && p <= ultimoPassoUsado) continue;
    const esperado = codigoNoPasso(segredo, p);
    if (crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(c))) return p;
  }
  return null;
}

export const uriOtpauth = (segredo: string, conta: string, emissor: string) =>
  `otpauth://totp/${encodeURIComponent(`${emissor}:${conta}`)}?secret=${segredo}&issuer=${encodeURIComponent(emissor)}&algorithm=SHA1&digits=${DIGITOS}&period=${PASSO}`;

/** 10 códigos de recuperação no formato XXXXX-XXXXX (sem caracteres ambíguos). */
export function novosCodigosRecuperacao(): string[] {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 10 }, () => {
    const b = crypto.randomBytes(10);
    const s = Array.from(b, (x) => alfabeto[x % alfabeto.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export const normalizarRecuperacao = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
