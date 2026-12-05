import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { db } from './db';
import { config } from './config';
import { hashSenha, verificarSenha, sha256, tokenAleatorio, decifrar, hmacHex } from './cripto';
import { ErroNegocio } from './erros';
import { auditar } from './auditoria';
import { verificarCodigo, normalizarRecuperacao } from './totp';
import { EQUIPE, type Permissao } from '@/lib/dominio';
import { temPermissao } from './permissoes';
import type { Papel } from '@/generated/prisma/enums';

export const COOKIE_SESSAO = 'fx_sessao';
const SENHA_FALSA = hashSenha('senha-falsa-para-tempo-constante');

/** Sessões da equipe: expiram por inatividade e têm duração máxima menor que as de clientes. */
export const SESSAO_EQUIPE = { inatividadeMs: 2 * 3_600_000, maximaMs: 12 * 3_600_000 };
/** Janela do "modo protegido": depois de confirmar a identidade, ações sensíveis ficam liberadas por este tempo. */
export const JANELA_REAUTENTICACAO_MS = 15 * 60_000;
export const MSG_REAUTENTICAR = 'Ação protegida: confirme sua identidade em "Liberar ações sensíveis", no topo do painel, e tente de novo.';

/**
 * IP real do visitante. Na Vercel o cabeçalho x-forwarded-for pode trazer valores enviados pelo próprio
 * cliente; x-vercel-forwarded-for / x-real-ip são definidos pela plataforma e não podem ser forjados.
 */
export async function ipAtual() {
  const h = await headers();
  const confiavel = process.env.VERCEL ? h.get('x-vercel-forwarded-for') || h.get('x-real-ip') : null;
  return (confiavel?.split(',')[0] || h.get('x-forwarded-for')?.split(',')[0] || h.get('x-real-ip') || '127.0.0.1').trim().slice(0, 64);
}

/**
 * Limite de tentativas compartilhado entre todas as instâncias (no banco). Na Vercel cada requisição pode
 * cair numa instância diferente, então um contador em memória não protegia nada.
 */
export async function limitarTaxa(chave: string, max: number, janelaMs: number) {
  // Horário vindo da aplicação (as colunas são timestamp sem fuso, gravadas em UTC pelo Prisma;
  // now() do banco viria no fuso da sessão e deslocaria a janela)
  const agora = new Date();
  const ate = new Date(agora.getTime() + janelaMs);
  const [r] = await db.$queryRaw<{ contagem: number }[]>`
    INSERT INTO "LimiteTaxa" ("chave", "contagem", "expiraEm") VALUES (${chave}, 1, ${ate})
    ON CONFLICT ("chave") DO UPDATE SET
      "contagem" = CASE WHEN "LimiteTaxa"."expiraEm" < ${agora} THEN 1 ELSE "LimiteTaxa"."contagem" + 1 END,
      "expiraEm" = CASE WHEN "LimiteTaxa"."expiraEm" < ${agora} THEN EXCLUDED."expiraEm" ELSE "LimiteTaxa"."expiraEm" END
    RETURNING "contagem"`;
  if (r.contagem > max) throw new ErroNegocio('Muitas tentativas. Aguarde alguns minutos e tente novamente.', 429);
}

export function validarSenhaForte(senha: string) {
  if (senha.length < 10 || !/[a-zA-Z]/.test(senha) || !/\d/.test(senha)) {
    throw new ErroNegocio('A senha deve ter ao menos 10 caracteres, com letras e números.');
  }
}

/** Verificação em duas etapas obrigatória para a equipe (desligável só com EXIGIR_2FA_EQUIPE=0). */
export const exige2faEquipe = () => process.env.EXIGIR_2FA_EQUIPE !== '0';

/**
 * eautenticado: a sessão nasce com as ações sensíveis liberadas — só quando a pessoa ACABOU de provar a
 * identidade completa (senha, e o código do autenticador se tiver 2FA). Sessões criadas por cadastro ou
 * troca de senha nascem travadas (V13 da vistoria).
 */
async function criarSessao(usuarioId: string, opcoes: { mfaPendente?: boolean; equipe?: boolean; reautenticado?: boolean } = {}) {
  const token = tokenAleatorio();
  const duracao = opcoes.equipe ? SESSAO_EQUIPE.maximaMs : config.sessaoDias * 86_400_000;
  const expiraEm = new Date(Date.now() + (opcoes.mfaPendente ? 10 * 60_000 : duracao));
  const h = await headers();
  await db.sessao.create({
    data: {
      tokenHash: sha256(token), usuarioId, expiraEm, ip: await ipAtual(), userAgent: h.get('user-agent')?.slice(0, 200),
      mfaPendente: !!opcoes.mfaPendente, reautenticadoEm: !opcoes.mfaPendente && opcoes.reautenticado ? new Date() : null,
    },
  });
  (await cookies()).set(COOKIE_SESSAO, token, { httpOnly: true, secure: config.producao, sameSite: 'lax', path: '/', expires: expiraEm });
}

/** Avisa o dono da conta quando há login a partir de um navegador/dispositivo não visto nos últimos 90 dias. */
async function avisarNovoDispositivo(usuario: { id: string; email: string; nome: string }, ip: string) {
  const ua = (await headers()).get('user-agent')?.slice(0, 200) ?? null;
  const conhecido = await db.sessao.count({ where: { usuarioId: usuario.id, userAgent: ua, mfaPendente: false, criadoEm: { gt: new Date(Date.now() - 90 * 86_400_000) } } });
  if (conhecido > 1) return; // a sessão recém-criada já conta 1
  const { enviarEmail } = await import('./notificacoes');
  const { FARMACIA } = await import('@/lib/farmacia');
  await enviarEmail(usuario.email, `${FARMACIA.nome}: novo acesso à sua conta`,
    `Olá, ${usuario.nome.split(' ')[0]}.\n\nSua conta foi acessada agora de um dispositivo novo.\nIP: ${ip}\nNavegador: ${ua ?? 'desconhecido'}\n\nSe foi você, ignore esta mensagem. Se não foi, troque sua senha imediatamente e encerre as outras sessões em ${FARMACIA.site}/conta/seguranca.`,
  ).catch((e) => console.error('[aviso de acesso]', e));
}

export type ResultadoEntrar = { usuario: { id: string; papel: Papel }; precisaSegundoFator: boolean };

export async function entrar(email: string, senha: string): Promise<ResultadoEntrar> {
  const ip = await ipAtual();
  await limitarTaxa(`login:${ip}`, 20, 10 * 60_000);
  const emailNorm = email.toLowerCase().trim();
  // Por e-mail + IP, ANTES de saber se a conta existe (mesma resposta para todos os e-mails)
  await limitarTaxa(`login-email:${sha256(emailNorm)}:${ip}`, 5, 15 * 60_000);
  const u = await db.usuario.findUnique({ where: { email: emailNorm } });
  if (!u || !u.ativo) {
    verificarSenha(senha, SENHA_FALSA); // tempo constante: não revela se o e-mail existe
    throw new ErroNegocio('E-mail ou senha inválidos.', 401);
  }
  // Conta bloqueada responde igual a senha errada (não revela que o e-mail existe — V15) e a senha é
  // conferida mesmo assim (tempo constante). O bloqueio é por conta + IP: quem erra de um endereço não
  // tranca o dono, que entra de outro; um teto por conta (50/h) segura ataque distribuído.
  const bloqueado = u.bloqueadoAte && u.bloqueadoAte > new Date();
  const senhaOk = verificarSenha(senha, u.senhaHash);
  if (bloqueado || !senhaOk) {
    if (!senhaOk) {
      // Incremento atômico: rajadas paralelas contam todas (V15)
      const r = await db.usuario.update({ where: { id: u.id }, data: { tentativasFalhas: { increment: 1 } }, select: { tentativasFalhas: true } });
      if (r.tentativasFalhas >= 50) await db.usuario.update({ where: { id: u.id }, data: { bloqueadoAte: new Date(Date.now() + 15 * 60_000), tentativasFalhas: 0 } });
      await auditar('login.falha', { usuarioId: u.id, ip });
    }
    throw new ErroNegocio('E-mail ou senha inválidos.', 401);
  }
  await db.usuario.update({ where: { id: u.id }, data: { tentativasFalhas: 0, bloqueadoAte: null } });
  const equipe = EQUIPE.includes(u.papel);
  if (u.totpAtivoEm) {
    await criarSessao(u.id, { mfaPendente: true, equipe });
    await auditar('login.senha_ok_aguardando_2fa', { usuarioId: u.id, ip });
    return { usuario: u, precisaSegundoFator: true };
  }
  await criarSessao(u.id, { equipe, reautenticado: true });
  await auditar('login.sucesso', { usuarioId: u.id, ip });
  await avisarNovoDispositivo(u, ip);
  return { usuario: u, precisaSegundoFator: false };
}

const indiceRecuperacao = (c: string) => hmacHex(config.chaves.indice, `rec:${normalizarRecuperacao(c)}`);

/**
 * Confere o código do autenticador (ou um código de recuperação) de um usuário. Impede reuso do mesmo
 * código TOTP e consome o código de recuperação usado.
 */
export async function conferirSegundoFator(usuarioId: string, codigo: string): Promise<'totp' | 'recuperacao' | null> {
  const u = await db.usuario.findUniqueOrThrow({ where: { id: usuarioId }, select: { totpSegredoCifrado: true, totpUltimoPasso: true, codigosRecuperacao: true } });
  if (!u.totpSegredoCifrado) return null;
  const passo = verificarCodigo(decifrar(u.totpSegredoCifrado)!, codigo, u.totpUltimoPasso);
  if (passo !== null) {
    // Atualização condicional: duas requisições simultâneas com o mesmo código não passam as duas
    const r = await db.usuario.updateMany({ where: { id: usuarioId, OR: [{ totpUltimoPasso: null }, { totpUltimoPasso: { lt: passo } }] }, data: { totpUltimoPasso: passo } });
    return r.count ? 'totp' : null;
  }
  const norm = normalizarRecuperacao(codigo);
  // Formato atual (10 caracteres, índice HMAC) ou o de 27/11 (8 caracteres, SHA-256), que pode existir em produção
  const h = norm.length === 10 ? indiceRecuperacao(codigo) : norm.length === 8 ? sha256(norm) : null;
  if (h && u.codigosRecuperacao.includes(h)) {
    // Consumo atômico: só uma requisição remove o código (V14)
    const n = await db.$executeRaw`UPDATE "Usuario" SET "codigosRecuperacao" = array_remove("codigosRecuperacao", ${h}) WHERE id = ${usuarioId} AND ${h} = ANY("codigosRecuperacao")`;
    return n ? 'recuperacao' : null;
  }
  return null;
}
export const hashCodigosRecuperacao = (codigos: string[]) => codigos.map(indiceRecuperacao);

/** Segunda etapa do login: valida o código e libera a sessão pendente. */
export async function concluirSegundoFator(codigo: string) {
  const ip = await ipAtual();
  await limitarTaxa(`2fa:${ip}`, 30, 10 * 60_000);
  const jar = await cookies();
  const token = jar.get(COOKIE_SESSAO)?.value;
  const s = token ? await db.sessao.findUnique({ where: { tokenHash: sha256(token) }, include: { usuario: true } }) : null;
  if (!s || !s.mfaPendente || s.expiraEm < new Date() || !s.usuario.ativo) throw new ErroNegocio('Sua verificação expirou. Entre com e-mail e senha de novo.', 401);
  // Teto por CONTA (não só por sessão/IP): refazer o login de outro IP não renova as tentativas
  await limitarTaxa(`2fa-conta:${s.usuarioId}`, 15, 15 * 60_000);
  const tipo = await conferirSegundoFator(s.usuarioId, codigo);
  if (!tipo) {
    const n = s.tentativasMfa + 1;
    if (n >= 5) {
      await db.sessao.delete({ where: { id: s.id } });
      jar.delete(COOKIE_SESSAO);
      await auditar('login.2fa_bloqueado', { usuarioId: s.usuarioId, ip });
      throw new ErroNegocio('Código incorreto 5 vezes. Entre com e-mail e senha de novo.', 401);
    }
    await db.sessao.update({ where: { id: s.id }, data: { tentativasMfa: n } });
    await auditar('login.2fa_falha', { usuarioId: s.usuarioId, ip });
    throw new ErroNegocio('Código incorreto. Confira o app autenticador (o código muda a cada 30 segundos).', 401);
  }
  // Troca o token (a sessão pendente não é promovida: evita fixação de sessão)
  await db.sessao.delete({ where: { id: s.id } });
  await criarSessao(s.usuarioId, { equipe: EQUIPE.includes(s.usuario.papel), reautenticado: true });
  await auditar(tipo === 'recuperacao' ? 'login.sucesso_codigo_recuperacao' : 'login.sucesso', { usuarioId: s.usuarioId, ip, detalhes: { segundoFator: tipo } });
  await avisarNovoDispositivo(s.usuario, ip);
  return { papel: s.usuario.papel, restantesRecuperacao: tipo === 'recuperacao' ? s.usuario.codigosRecuperacao.length - 1 : null };
}

export async function iniciarSessao(usuarioId: string) {
  const u = await db.usuario.findUniqueOrThrow({ where: { id: usuarioId }, select: { papel: true } });
  await criarSessao(usuarioId, { equipe: EQUIPE.includes(u.papel) });
}

export async function sair() {
  const jar = await cookies();
  const token = jar.get(COOKIE_SESSAO)?.value;
  if (token) await db.sessao.deleteMany({ where: { tokenHash: sha256(token) } });
  jar.delete(COOKIE_SESSAO);
}

const SELECAO_USUARIO = { id: true, nome: true, email: true, papel: true, lojaId: true, crf: true, pontos: true, ativo: true, telefone: true, totpAtivoEm: true } as const;

/** Sessão válida atual (memorizada por requisição). Sessões aguardando 2FA não contam como login. */
export const sessaoAtual = cache(async () => {
  const token = (await cookies()).get(COOKIE_SESSAO)?.value;
  if (!token) return null;
  const s = await db.sessao.findUnique({ where: { tokenHash: sha256(token) }, include: { usuario: { select: SELECAO_USUARIO } } });
  if (!s || s.mfaPendente || s.expiraEm < new Date() || !s.usuario.ativo) return null;
  const agora = Date.now();
  if (EQUIPE.includes(s.usuario.papel) && agora - s.ultimoUsoEm.getTime() > SESSAO_EQUIPE.inatividadeMs) {
    await db.sessao.delete({ where: { id: s.id } }).catch(() => undefined);
    return null;
  }
  // Atualiza o "último uso" no máximo a cada 5 minutos (evita uma escrita por requisição)
  if (agora - s.ultimoUsoEm.getTime() > 5 * 60_000) await db.sessao.update({ where: { id: s.id }, data: { ultimoUsoEm: new Date() } }).catch(() => undefined);
  return s;
});

/** Usuário da sessão atual (memorizado por requisição). */
export const usuarioAtual = cache(async () => (await sessaoAtual())?.usuario ?? null);

export type UsuarioSessao = NonNullable<Awaited<ReturnType<typeof usuarioAtual>>>;

export const ehEquipe = (papel: Papel) => EQUIPE.includes(papel);
const faltaSegundoFator = (u: UsuarioSessao) => ehEquipe(u.papel) && !u.totpAtivoEm && exige2faEquipe();

/** Exige login (para páginas). Redireciona para /entrar. */
export async function exigirLogin(voltar = '/conta') {
  const u = await usuarioAtual();
  if (!u) redirect(`/entrar?voltar=${encodeURIComponent(voltar)}`);
  return u;
}

/** Exige permissão de backoffice (para páginas e ações). */
export async function exigirPermissao(p: Permissao) {
  const u = await usuarioAtual();
  if (!u) redirect('/entrar?voltar=/admin');
  if (faltaSegundoFator(u)) throw new ErroNegocio('Ative a verificação em duas etapas em Minha conta › Segurança para usar o painel.', 403);
  if (!(await temPermissao(u.papel, p))) throw new ErroNegocio('Você não tem permissão para esta operação.', 403);
  return u;
}

/** Exige que a identidade tenha sido confirmada nos últimos minutos ("modo protegido"). */
export async function exigirReautenticacao() {
  const s = await sessaoAtual();
  if (!s) throw new ErroNegocio('Faça login para continuar.', 401);
  if (!s.reautenticadoEm || Date.now() - s.reautenticadoEm.getTime() > JANELA_REAUTENTICACAO_MS) throw new ErroNegocio(MSG_REAUTENTICAR, 403);
  return s;
}

/** Permissão + identidade confirmada: para ações críticas (financeiro, preços, cancelamentos, permissões…). */
export async function exigirPermissaoSensivel(p: Permissao) {
  const u = await exigirPermissao(p);
  await exigirReautenticacao();
  return u;
}

/** Confirma a identidade (código do autenticador; sem 2FA ativo, a senha) e libera o modo protegido. */
export async function confirmarIdentidade(codigoOuSenha: string) {
  const s = await sessaoAtual();
  if (!s) throw new ErroNegocio('Faça login para continuar.', 401);
  const ip = await ipAtual();
  await limitarTaxa(`reauth:${s.usuarioId}`, 10, 15 * 60_000);
  let ok: boolean;
  if (s.usuario.totpAtivoEm) ok = !!(await conferirSegundoFator(s.usuarioId, codigoOuSenha));
  else {
    const u = await db.usuario.findUniqueOrThrow({ where: { id: s.usuarioId }, select: { senhaHash: true } });
    ok = verificarSenha(codigoOuSenha, u.senhaHash);
  }
  if (!ok) {
    await auditar('identidade.falha', { usuarioId: s.usuarioId, ip });
    throw new ErroNegocio(s.usuario.totpAtivoEm ? 'Código incorreto.' : 'Senha incorreta.', 401);
  }
  await db.sessao.update({ where: { id: s.id }, data: { reautenticadoEm: new Date() } });
  await auditar('identidade.confirmada', { usuarioId: s.usuarioId, ip });
}

/** Para ações: exige login sem redirecionar. */
export async function exigirUsuario() {
  const u = await usuarioAtual();
  if (!u) throw new ErroNegocio('Faça login para continuar.', 401);
  return u;
}

/** Para páginas do painel: visitante → login; cliente → loja; equipe sem 2FA → configurar; sem permissão → painel. */
export async function paginaAdmin(p: Permissao) {
  const u = await usuarioAtual();
  if (!u) redirect('/entrar?voltar=/admin');
  if (!EQUIPE.includes(u.papel)) redirect('/');
  if (faltaSegundoFator(u)) redirect('/conta/seguranca?exigido=1');
  if (!(await temPermissao(u.papel, p))) redirect('/admin?negado=1');
  return u;
}

/**
 * Para rotas de API do painel (downloads, exportações, atualização automática): mesmas regras das telas
 * — login, equipe, 2FA obrigatório, permissão e, se `sensivel`, identidade confirmada. Devolve o usuário
 * ou a resposta de recusa pronta.
 */
export async function usuarioDaApi(p: Permissao, opcoes: { sensivel?: boolean } = {}): Promise<{ u: UsuarioSessao; negado?: undefined } | { u?: undefined; negado: Response }> {
  const s = await sessaoAtual();
  const nega = (msg: string, status = 403) => ({ negado: Response.json({ erro: msg }, { status, headers: { 'cache-control': 'no-store' } }) });
  if (!s) return nega('Faça login.', 401);
  const u = s.usuario;
  if (!EQUIPE.includes(u.papel)) return nega('Acesso negado.');
  if (faltaSegundoFator(u)) return nega('Ative a verificação em duas etapas.');
  if (!(await temPermissao(u.papel, p))) return nega('Sem permissão.');
  if (opcoes.sensivel && (!s.reautenticadoEm || Date.now() - s.reautenticadoEm.getTime() > JANELA_REAUTENTICACAO_MS)) return nega(MSG_REAUTENTICAR);
  return { u };
}

/**
 * Isolamento entre lojas (V02): quem é de uma loja só mexe em registros dela. O Administrador (dono)
 * e a equipe sem loja fixa (rede) enxergam todas.
 */
export function garantirLoja(u: { papel: Papel; lojaId: string | null }, lojaId: string | null | undefined) {
  if (u.papel === 'ADMIN' || !u.lojaId) return;
  if (lojaId !== u.lojaId) throw new ErroNegocio('Registro de outra loja.', 403);
}

/** Loja que o usuário da equipe enxerga (admin vê todas; demais, a própria). */
export const lojaDoUsuario = (u: UsuarioSessao) => (u.papel === 'ADMIN' || !u.lojaId ? null : u.lojaId);
