import 'server-only';
import { db } from './db';

/**
 * Rotinas periódicas do servidor. Na Vercel (serverless) não existe processo contínuo, então um
 * setInterval não roda: as rotinas são disparadas por
 *  1. Vercel Cron → /api/cron/rotinas (vercel.json), protegido por CRON_SECRET;
 *  2. carona no tráfego: telas do painel e da conta chamam `rotinasSeVencidas()` depois de responder
 *     (after()), no máximo uma vez por minuto em toda a rede (trava no banco, vale entre instâncias).
 * Em servidor próprio (npm start) o src/instrumentation.ts continua chamando a cada minuto.
 */
export async function executarRotinas() {
  const { expirarPagamentosPendentes } = await import('./pedidos');
  const pixExpirados = await expirarPagamentosPendentes();
  return { pixExpirados };
}

/** Pega a vez de rodar (uma instância por janela). Devolve false se outra já rodou há menos de `janelaMs`. */
async function pegarVez(chave: string, janelaMs: number) {
  const agora = new Date();
  const ate = new Date(agora.getTime() + janelaMs);
  const linhas = await db.$queryRaw<{ chave: string }[]>`
    INSERT INTO "LimiteTaxa" ("chave", "contagem", "expiraEm") VALUES (${chave}, 1, ${ate})
    ON CONFLICT ("chave") DO UPDATE SET "contagem" = 1, "expiraEm" = EXCLUDED."expiraEm"
      WHERE "LimiteTaxa"."expiraEm" < ${agora}
    RETURNING "chave"`;
  return linhas.length > 0;
}

/** Roda as rotinas se a última execução tiver mais de 1 minuto. Nunca lança erro (é chamada de carona). */
export async function rotinasSeVencidas() {
  try {
    if (await pegarVez('rotina:geral', 60_000)) await executarRotinas();
  } catch (e) {
    console.error('[rotinas]', e);
  }
}
