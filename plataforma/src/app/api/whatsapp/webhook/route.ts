import { connection } from 'next/server';
import { obterSegredo } from '@/server/integracoes';
import { compararSeguro } from '@/server/cripto';
import { processarEvento } from '@/server/whatsapp/webhook';

const LIMITE_BYTES = 12 * 1024 * 1024;

/**
 * Lê o corpo contando os bytes de verdade (V21 da vistoria): o Content-Length pode faltar (envio em
 * partes) ou mentir. Passou do limite, para de ler na hora.
 */
async function lerComLimite(req: Request): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > LIMITE_BYTES) return null;
  if (!req.body) return '';
  const leitor = req.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > LIMITE_BYTES) { await leitor.cancel(); return null; }
    partes.push(value);
  }
  return Buffer.concat(partes).toString('utf8');
}

/** Recebe os eventos da Evolution API (mensagens novas e confirmações de leitura). */
export async function POST(req: Request) {
  await connection();
  const esperado = await obterSegredo('WHATSAPP_WEBHOOK_TOKEN');
  const recebido = new URL(req.url).searchParams.get('token') ?? '';
  if (!esperado || !compararSeguro(recebido, esperado)) return new Response('Não autorizado', { status: 401 });
  const corpo = await lerComLimite(req);
  if (corpo === null) return new Response('Grande demais', { status: 413 });
  try {
    await processarEvento(JSON.parse(corpo));
  } catch (e) {
    console.error('[whatsapp] webhook', e);
    return new Response('erro', { status: 500 });
  }
  return new Response('ok');
}
