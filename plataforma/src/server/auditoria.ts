import 'server-only';
import { db, type Tx } from './db';
import { chaveiro } from './config';
import { sha256, hmacHex } from './cripto';
import type { Prisma } from '@/generated/prisma/client';

type Entrada = { usuarioId?: string | null; alvo?: string | null; ip?: string | null; detalhes?: Prisma.InputJsonValue };

/**
 * Formato do hash de cada registro:
 *  - `h2:<idChave>:<hex>` HMAC-SHA256 com chave derivada da APP_MASTER_KEY. Quem tem acesso só ao banco
 *    não consegue recalcular a cadeia depois de alterar um registro. O id permite verificar registros
 *    assinados antes de uma rotação (chaves antigas ficam no chaveiro).
 *  - `<hex>` SHA-256 puro: registros antigos, aceitos apenas ANTES do primeiro `h2` (sem rebaixamento).
 * Além disso, o banco recusa UPDATE/DELETE na tabela (migração auditoria_imutavel).
 */
const PREFIXO = 'h2:';
const assinar = (base: unknown) => `${PREFIXO}${chaveiro.atual.id}:${hmacHex(chaveiro.atual.auditoria, JSON.stringify(base))}`;
function conferirAssinatura(base: unknown, hash: string) {
  const [, id, hex] = hash.split(':');
  const v = id ? chaveiro.porId(id) : null;
  return !!v && hex === hmacHex(v.auditoria, JSON.stringify(base));
}

/**
 * Registra um evento na trilha encadeada. Um advisory lock serializa as inserções, garantindo
 * que cada registro aponte para o anterior mesmo sob concorrência.
 */
export async function auditar(acao: string, e: Entrada = {}, tx?: Tx) {
  const run = async (t: Tx) => {
    await t.$executeRaw`SELECT pg_advisory_xact_lock(424242)`;
    const ultimo = await t.auditoria.findFirst({ orderBy: { seq: 'desc' }, select: { hash: true } });
    const hashAnterior = ultimo?.hash ?? 'GENESIS';
    const criadoEm = new Date();
    const base = { acao, usuarioId: e.usuarioId ?? null, alvo: e.alvo ?? null, ip: e.ip ?? null, detalhes: e.detalhes ?? null, criadoEm: criadoEm.toISOString(), hashAnterior };
    await t.auditoria.create({ data: { acao, usuarioId: base.usuarioId, alvo: base.alvo, ip: base.ip, detalhes: e.detalhes, hashAnterior, hash: assinar(base), criadoEm } });
  };
  if (tx) return run(tx);
  return db.$transaction(run);
}

export type ResultadoCadeia = { integra: boolean; total: number; falhaEm: number | null; ultimoHash: string | null };

/** Recalcula a cadeia inteira (em blocos) e aponta o primeiro registro adulterado, se houver. */
export async function verificarCadeia(): Promise<ResultadoCadeia> {
  let anterior = 'GENESIS';
  let total = 0;
  let jaAssinado = false;
  let cursor = 0;
  for (;;) {
    const bloco = await db.auditoria.findMany({ where: { seq: { gt: cursor } }, orderBy: { seq: 'asc' }, take: 2000 });
    if (!bloco.length) break;
    for (const r of bloco) {
      total++;
      const base = { acao: r.acao, usuarioId: r.usuarioId, alvo: r.alvo, ip: r.ip, detalhes: r.detalhes ?? null, criadoEm: r.criadoEm.toISOString(), hashAnterior: r.hashAnterior };
      const assinado = r.hash.startsWith(PREFIXO);
      const ok = r.hashAnterior === anterior && (assinado ? conferirAssinatura(base, r.hash) : !jaAssinado && sha256(JSON.stringify(base)) === r.hash);
      if (!ok) return { integra: false, total, falhaEm: r.seq, ultimoHash: anterior };
      jaAssinado ||= assinado;
      anterior = r.hash;
    }
    cursor = bloco[bloco.length - 1].seq;
  }
  return { integra: true, total, falhaEm: null, ultimoHash: total ? anterior : null };
}
