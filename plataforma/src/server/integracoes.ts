import 'server-only';
import { db } from './db';
import { cifrar, decifrar } from './cripto';
import { auditar } from './auditoria';
import { ErroNegocio } from './erros';

/** Integrações configuráveis pelo painel. O valor fica cifrado no banco (AES-256-GCM). */
export const INTEGRACOES = {
  ANTHROPIC_API_KEY: { nome: 'Assistente virtual (Anthropic / Claude)', formato: /^sk-ant-[A-Za-z0-9_-]{20,}$/ },
  EVOLUTION_URL: { nome: 'WhatsApp · endereço do servidor Evolution API', formato: /^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/ },
  EVOLUTION_API_KEY: { nome: 'WhatsApp · chave da Evolution API', formato: /^\S{10,200}$/ },
  WHATSAPP_WEBHOOK_TOKEN: { nome: 'WhatsApp · token interno do webhook', formato: /^[\w-]{24,}$/ },
  FOCUSNFE_TOKEN: { nome: 'Notas fiscais · token da Focus NFe (baixar notas de compra pela chave)', formato: /^[A-Za-z0-9]{20,80}$/ },
} as const;
export type ChaveIntegracao = keyof typeof INTEGRACOES;

const cache = new Map<string, { valor: string | null; ate: number }>();

/** Valor configurado no painel; se não houver, usa a variável de ambiente de mesmo nome. */
export async function obterSegredo(chave: ChaveIntegracao): Promise<string | null> {
  const c = cache.get(chave);
  if (c && c.ate > Date.now()) return c.valor;
  let valor: string | null = null;
  try {
    const r = await db.integracao.findUnique({ where: { chave } });
    valor = r ? decifrar(r.valorCifrado) : null;
  } catch (e) {
    console.error('[integracoes]', e);
  }
  valor ??= process.env[chave] || null;
  cache.set(chave, { valor, ate: Date.now() + 60_000 });
  return valor;
}

export async function salvarSegredo(chave: ChaveIntegracao, valor: string, usuarioId: string) {
  await db.integracao.upsert({
    where: { chave },
    create: { chave, valorCifrado: cifrar(valor), finalVisivel: valor.slice(-4), atualizadoPor: usuarioId },
    update: { valorCifrado: cifrar(valor), finalVisivel: valor.slice(-4), atualizadoPor: usuarioId },
  });
  cache.delete(chave);
  await auditar('integracao.atualizada', { usuarioId, detalhes: { chave } });
}

export async function removerSegredo(chave: ChaveIntegracao, usuarioId: string) {
  await db.integracao.deleteMany({ where: { chave } });
  cache.delete(chave);
  await auditar('integracao.removida', { usuarioId, detalhes: { chave } });
}

/**
 * Política de rotação (cofre de segredos): chave de API a cada 180 dias; token interno do webhook a
 * cada 90. Vencido aparece em Integrações e na Saúde do sistema.
 */
export const ROTACAO_DIAS: Record<ChaveIntegracao, number> = { ANTHROPIC_API_KEY: 180, EVOLUTION_URL: 3650, EVOLUTION_API_KEY: 180, WHATSAPP_WEBHOOK_TOKEN: 90, FOCUSNFE_TOKEN: 180 };

export async function situacaoIntegracoes() {
  const salvas = await db.integracao.findMany();
  return (Object.keys(INTEGRACOES) as ChaveIntegracao[]).map((k) => {
    const s = salvas.find((x) => x.chave === k);
    const idadeDias = s ? Math.floor((Date.now() - s.atualizadoEm.getTime()) / 86_400_000) : null;
    return {
      chave: k, nome: INTEGRACOES[k].nome, origem: s ? 'painel' : process.env[k] ? 'ambiente' : null,
      final: s?.finalVisivel ?? (process.env[k] ? process.env[k]!.slice(-4) : null), atualizadoEm: s?.atualizadoEm ?? null,
      idadeDias, rotacaoDias: ROTACAO_DIAS[k], vencida: idadeDias !== null && idadeDias > ROTACAO_DIAS[k],
    };
  });
}

/** IP de rede interna, loopback, link-local (inclui metadados de nuvem 169.254.169.254) ou reservado. */
export function ipInterno(ip: string) {
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

/**
 * Servidor externo configurado pelo painel: o nome precisa resolver só para IPs públicos (o site não pode
 * ser usado para sondar a rede interna nem os metadados da nuvem — V20 da vistoria).
 */
export async function exigirHostPublico(url: string) {
  const { hostname } = new URL(url);
  const { lookup } = await import('node:dns/promises');
  const enderecos = await lookup(hostname.replace(/^\[|\]$/g, ''), { all: true }).catch(() => null);
  if (!enderecos?.length) throw new ErroNegocio('Não foi possível encontrar esse servidor. Confira o endereço.');
  if (enderecos.some((e) => ipInterno(e.address))) throw new ErroNegocio('Endereço de rede interna não é permitido. Use o endereço público do servidor.');
}

/**
 * Pagamentos simulados: ligados fora de produção e nas PRÉVIAS da Vercel com PAGAMENTOS_SIMULADOS=1.
 * Nunca no ambiente de produção da Vercel, nem com a variável ligada por engano: lá um "cartão" inventado
 * ou o simulador de PIX aprovariam pedidos sem dinheiro (V19 da vistoria).
 */
export const pagamentosSimulados = () =>
  process.env.NODE_ENV !== 'production' || (process.env.PAGAMENTOS_SIMULADOS === '1' && process.env.VERCEL_ENV !== 'production');
