import 'server-only';
import { db, type Tx } from './db';
import { chaveiro } from './config';
import { sha256, hmacHex } from './cripto';
import type { Prisma } from '@/generated/prisma/client';

type Entrada = { usuarioId?: string | null; alvo?: string | null; ip?: string | null; detalhes?: Prisma.InputJsonValue };

/**
 * Formatos de hash que existem na trilha (todos encadeados pelo hashAnterior):
 *  - `h2:<idChave>:<hex>` — HMAC-SHA256 do JSON canônico com chave derivada da APP_MASTER_KEY. É o formato
 *    gravado hoje: quem tem acesso só ao banco não consegue recalcular a cadeia depois de alterar um registro.
 *    O id permite conferir registros assinados antes de uma rotação (chaves antigas ficam no chaveiro).
 *  - `<hex>` com versaoHash = 2 — SHA-256 do JSON canônico, gravado entre 27/11 e a unificação das versões.
 *  - `<hex>` com versaoHash = 1 — SHA-256 do JSON comum (registros mais antigos).
 * A versão unificada grava versaoHash = 3 e inclui a versão DENTRO do conteúdo assinado (trocar o número quebra a
 * assinatura). Depois do primeiro registro v3 conferido, qualquer registro sem HMAC é tratado como adulteração:
 * impede "rebaixar" a cadeia para um hash que quem só tem o banco consegue recalcular.
 * Além disso, o banco recusa UPDATE/DELETE na tabela (migração auditoria_imutavel).
 */
const PREFIXO = 'h2:';
/** Tolerância para relógios de instâncias diferentes: a data de criação deve crescer com o seq. */
const FOLGA_RELOGIO_MS = 2 * 60_000;

/**
 * JSON canônico (chaves em ordem alfabética, em todos os níveis). O Postgres guarda detalhes como JSONB,
 * que REORDENA as chaves: sem isto o hash recalculado na conferência não bateria com o gravado.
 * Produz exatamente a mesma saída nas duas implementações que existiram (h2 e versaoHash 2).
 */
export function jsonCanonico(v: unknown): string {
  const ordenar = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(ordenar);
    if (x && typeof x === 'object' && !(x instanceof Date)) return Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, ordenar((x as Record<string, unknown>)[k])]));
    return x;
  };
  return JSON.stringify(ordenar(JSON.parse(JSON.stringify(v ?? null))));
}

const VERSAO_ATUAL = 3;
const assinar = (base: object) => `${PREFIXO}${chaveiro.atual.id}:${hmacHex(chaveiro.atual.auditoria, jsonCanonico({ ...base, versao: VERSAO_ATUAL }))}`;
function conferirAssinatura(base: unknown, hash: string) {
  const [, id, hex] = hash.split(':');
  const v = id ? chaveiro.porId(id) : null;
  return !!v && hex === hmacHex(v.auditoria, jsonCanonico(base));
}

function permutacoes<T>(a: T[]): T[][] {
  return a.length <= 1 ? [a] : a.flatMap((x, i) => permutacoes([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]));
}

/** Hash da versão 1: tenta a ordem devolvida e, para poucos campos, todas as ordens possíveis dos detalhes. */
function confereLegado(base: Record<string, unknown>, hash: string) {
  if (sha256(JSON.stringify(base)) === hash) return true;
  const d = base.detalhes;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  const chaves = Object.keys(d as object);
  if (chaves.length < 2 || chaves.length > 7) return false;
  return permutacoes(chaves).some((ordem) => sha256(JSON.stringify({ ...base, detalhes: Object.fromEntries(ordem.map((k) => [k, (d as Record<string, unknown>)[k]])) })) === hash);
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
    await t.auditoria.create({ data: { acao, usuarioId: base.usuarioId, alvo: base.alvo, ip: base.ip, detalhes: e.detalhes, hashAnterior, hash: assinar(base), criadoEm, versaoHash: VERSAO_ATUAL } });
  };
  if (tx) return run(tx);
  return db.$transaction(run);
}

/**
 * naoVerificaveis: registros ANTIGOS (versão 1) cujo detalhe tem várias chaves e cuja ordem original não deu
 * para reconstruir. O encadeamento deles é conferido, o conteúdo não; ficam contados à parte.
 */
export type ResultadoCadeia = { integra: boolean; total: number; falhaEm: number | null; ultimoHash: string | null; naoVerificaveis: number };

/** Recalcula a cadeia inteira (em blocos) e aponta o primeiro registro adulterado, se houver. */
export async function verificarCadeia(): Promise<ResultadoCadeia> {
  let anterior = 'GENESIS';
  let total = 0;
  let naoVerificaveis = 0;
  let ultimaData = 0;
  let soAssinados = false;
  let cursor = 0;
  for (;;) {
    const bloco = await db.auditoria.findMany({ where: { seq: { gt: cursor } }, orderBy: { seq: 'asc' }, take: 2000 });
    if (!bloco.length) break;
    for (const r of bloco) {
      total++;
      const base = { acao: r.acao, usuarioId: r.usuarioId, alvo: r.alvo, ip: r.ip, detalhes: r.detalhes ?? null, criadoEm: r.criadoEm.toISOString(), hashAnterior: r.hashAnterior };
      const quando = r.criadoEm.getTime();
      let ok = r.hashAnterior === anterior && quando >= ultimaData - FOLGA_RELOGIO_MS;
      if (ok) {
        if (r.hash.startsWith(PREFIXO)) {
          ok = conferirAssinatura(r.versaoHash >= 3 ? { ...base, versao: r.versaoHash } : base, r.hash);
          if (ok && r.versaoHash >= 3) soAssinados = true;
        } else if (soAssinados) ok = false;
        else if (r.versaoHash === 2) ok = sha256(jsonCanonico(base)) === r.hash;
        else if (!confereLegado(base, r.hash)) {
          const multiChave = !!r.detalhes && typeof r.detalhes === 'object' && !Array.isArray(r.detalhes) && Object.keys(r.detalhes).length > 1;
          if (multiChave) naoVerificaveis++;
          else ok = false;
        }
      }
      if (!ok) return { integra: false, total, falhaEm: r.seq, ultimoHash: anterior, naoVerificaveis };
      ultimaData = Math.max(ultimaData, quando);
      anterior = r.hash;
    }
    cursor = bloco[bloco.length - 1].seq;
  }
  return { integra: true, total, falhaEm: null, ultimoHash: total ? anterior : null, naoVerificaveis };
}
