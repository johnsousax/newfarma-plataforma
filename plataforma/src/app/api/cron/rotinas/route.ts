import { connection } from 'next/server';
import { compararSeguro } from '@/server/cripto';
import { executarRotinas } from '@/server/rotinas';

/** Chamado pela Vercel Cron (vercel.json): expira PIX não pagos e devolve o estoque reservado. Protegido por CRON_SECRET. */
export async function GET(req: Request) {
  await connection();
  const segredo = process.env.CRON_SECRET;
  const recebido = req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (!segredo || !compararSeguro(recebido, segredo)) return new Response('Acesso negado', { status: 401 });
  try {
    return Response.json({ ok: true, ...(await executarRotinas()) });
  } catch (e) {
    console.error('[cron rotinas]', e);
    return Response.json({ ok: false }, { status: 500 });
  }
}
