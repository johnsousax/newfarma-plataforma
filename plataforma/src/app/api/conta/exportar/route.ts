import { connection } from 'next/server';
import { db } from '@/server/db';
import { usuarioAtual, limitarTaxa } from '@/server/auth';
import { ErroNegocio } from '@/server/erros';
import { decifrar } from '@/server/cripto';
import { auditar } from '@/server/auditoria';

/** Exportação dos dados do titular (LGPD art. 18, V — portabilidade). */
export async function GET() {
  await connection();
  const u = await usuarioAtual();
  if (!u) return new Response('Não autenticado', { status: 401 });
  try { await limitarTaxa(`exportar:${u.id}`, 5, 60 * 60_000); } catch (e) { if (e instanceof ErroNegocio) return new Response(e.message, { status: 429 }); throw e; }
  const c = await db.usuario.findUniqueOrThrow({
    where: { id: u.id },
    include: {
      enderecos: true, favoritos: { include: { produto: { select: { nome: true } } } }, assinaturas: true, lembretes: true, movPontos: true,
      pedidos: { include: { itens: { select: { nome: true, quantidade: true, total: true } } } }, avaliacoes: true,
      conversas: { include: { mensagens: { orderBy: { criadoEm: 'asc' } } } },
    },
  });
  // Fora da exportação: credenciais e índices internos de segurança (V17) — não são dados do titular
  const { senhaHash: _s, cpfCifrado, cpfHash: _h, tentativasFalhas: _t, bloqueadoAte: _b, totpSegredoCifrado: _ts, totpUltimoPasso: _tp, codigosRecuperacao: _cr, telefoneHash: _th, conversas, ...resto } = c;
  const atendimentos = conversas.map((cv) => ({ id: cv.id, status: cv.status, criadoEm: cv.criadoEm, mensagens: cv.mensagens.map((m) => ({ autor: m.autor, em: m.criadoEm, texto: decifrar(m.textoCifrado), teveImagem: m.teveImagem })) }));
  await auditar('conta.exportacao_lgpd', { usuarioId: u.id });
  return new Response(JSON.stringify({ geradoEm: new Date().toISOString(), ...resto, cpf: decifrar(cpfCifrado), atendimentos }, null, 2), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="meus-dados.json"', 'cache-control': 'no-store' },
  });
}
