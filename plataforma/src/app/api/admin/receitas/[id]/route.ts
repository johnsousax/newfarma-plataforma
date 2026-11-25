import { connection } from 'next/server';
import { usuarioDaApi } from '@/server/auth';
import { db } from '@/server/db';
import { arquivoReceita } from '@/server/receitas';
import { auditar } from '@/server/auditoria';

/** Entrega a receita decifrada somente para farmacêutico/gestão, registrando cada acesso. */
export async function GET(_: Request, ctx: RouteContext<'/api/admin/receitas/[id]'>) {
  await connection();
  const { u, negado } = await usuarioDaApi('verReceitas');
  if (negado) return negado;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response('Não encontrado', { status: 404 });
  // Receita (dado de saúde) só para a equipe da loja do pedido (V02)
  const dono = await db.receita.findUnique({ where: { id }, select: { pedido: { select: { lojaId: true } } } });
  if (!dono || (u.papel !== 'ADMIN' && u.lojaId && dono.pedido.lojaId !== u.lojaId)) return new Response('Não encontrado', { status: 404 });
  const a = await arquivoReceita(id);
  if (!a) return new Response('Não encontrado', { status: 404 });
  await auditar('receita.visualizada', { usuarioId: u.id, alvo: id });
  return new Response(new Uint8Array(a.bytes), {
    headers: { 'content-type': a.mime, 'cache-control': 'no-store, private', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'", 'content-disposition': 'inline' },
  });
}
