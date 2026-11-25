'use server';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { z } from 'zod';
import QRCode from 'qrcode';
import { db } from '@/server/db';
import { executar, ErroNegocio } from '@/server/erros';
import { exigirUsuario, sessaoAtual, ipAtual, conferirSegundoFator, hashCodigosRecuperacao, confirmarIdentidade, exigirReautenticacao, limitarTaxa, ehEquipe, exige2faEquipe, sair } from '@/server/auth';
import { cifrar, decifrar } from '@/server/cripto';
import { novoSegredo, uriOtpauth, verificarCodigo, novosCodigosRecuperacao } from '@/server/totp';
import { auditar } from '@/server/auditoria';
import { FARMACIA } from '@/lib/farmacia';

const COOKIE_CONFIG = 'fx_totp_novo';

/** Quem não é Administrador não derruba nem zera o 2FA de um Administrador (V03). */
async function somenteAdminMexeEmAdmin(papelAtor: string, alvoId: string) {
  const alvo = await db.usuario.findUnique({ where: { id: alvoId }, select: { papel: true } });
  if (alvo?.papel === 'ADMIN' && papelAtor !== 'ADMIN') throw new ErroNegocio('Somente o Administrador mexe no acesso de um Administrador.', 403);
}

/** Passo 1: gera um segredo novo (ainda não ativo) e devolve o QR Code para escanear. */
export async function iniciarConfiguracao2fa() {
  return executar(async () => {
    const u = await exigirUsuario();
    // Trocar o aparelho de quem já tem 2FA exige identidade confirmada: uma sessão roubada não troca o autenticador
    if (u.totpAtivoEm) await exigirReautenticacao();
    await limitarTaxa(`2fa-config:${u.id}`, 10, 60 * 60_000);
    const segredo = novoSegredo();
    // O segredo provisório fica num cookie cifrado (httpOnly) até o usuário provar que escaneou
    (await cookies()).set(COOKIE_CONFIG, cifrar(JSON.stringify({ u: u.id, s: segredo })), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 600 });
    const uri = uriOtpauth(segredo, u.email, FARMACIA.nome);
    const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { svg, segredo: segredo.match(/.{1,4}/g)!.join(' ') };
  });
}

/** Passo 2: confere o primeiro código, ativa o 2FA e entrega os códigos de recuperação (mostrados uma única vez). */
export async function ativar2fa(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirUsuario();
    const jar = await cookies();
    const bruto = jar.get(COOKIE_CONFIG)?.value;
    const prov = bruto ? (JSON.parse(decifrar(bruto)!) as { u: string; s: string }) : null;
    if (!prov || prov.u !== u.id) throw new ErroNegocio('A configuração expirou. Gere o QR Code de novo.');
    const passo = verificarCodigo(prov.s, String(form.get('codigo') ?? ''));
    if (passo === null) throw new ErroNegocio('Código incorreto. Confira se o app mostra "New Farma Popular" e digite os 6 números atuais.');
    const codigos = novosCodigosRecuperacao();
    await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: cifrar(prov.s), totpAtivoEm: new Date(), totpUltimoPasso: passo, codigosRecuperacao: hashCodigosRecuperacao(codigos) } });
    jar.delete(COOKIE_CONFIG);
    // As outras sessões foram abertas só com senha: encerra todas, menos esta
    const s = await sessaoAtual();
    await db.sessao.deleteMany({ where: { usuarioId: u.id, NOT: { id: s?.id } } });
    if (s) await db.sessao.update({ where: { id: s.id }, data: { reautenticadoEm: new Date() } });
    await auditar('2fa.ativado', { usuarioId: u.id, ip: await ipAtual() });
    refresh();
    return { codigos };
  }, 'Verificação em duas etapas ativada.');
}

/** Desativa o 2FA (exige o código atual). Para a equipe, quando obrigatório, não é permitido. */
export async function desativar2fa(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirUsuario();
    if (ehEquipe(u.papel) && exige2faEquipe()) throw new ErroNegocio('Para a equipe a verificação em duas etapas é obrigatória. Use "trocar de celular" para configurar outro aparelho.');
    if (!(await conferirSegundoFator(u.id, String(form.get('codigo') ?? '')))) throw new ErroNegocio('Código incorreto.');
    await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: null, totpAtivoEm: null, totpUltimoPasso: null, codigosRecuperacao: [] } });
    await auditar('2fa.desativado', { usuarioId: u.id, ip: await ipAtual() });
    refresh();
  }, 'Verificação em duas etapas desativada.');
}

/** Gera novos códigos de recuperação (invalida os anteriores). Exige identidade confirmada. */
export async function novosCodigosRecuperacaoAcao() {
  return executar(async () => {
    const u = await exigirUsuario();
    await exigirReautenticacao();
    const codigos = novosCodigosRecuperacao();
    await db.usuario.update({ where: { id: u.id }, data: { codigosRecuperacao: hashCodigosRecuperacao(codigos) } });
    await auditar('2fa.codigos_regerados', { usuarioId: u.id, ip: await ipAtual() });
    refresh();
    return { codigos };
  });
}

/** "Liberar ações sensíveis": confirma a identidade e abre a janela do modo protegido. */
export async function confirmarIdentidadeAcao(_: unknown, form: FormData) {
  return executar(async () => {
    await confirmarIdentidade(String(form.get('codigo') ?? ''));
    refresh();
  }, 'Ações sensíveis liberadas por 15 minutos.');
}

export async function encerrarSessaoAcao(id: string) {
  return executar(async () => {
    const u = await exigirUsuario();
    const r = await db.sessao.deleteMany({ where: { id: z.string().uuid().parse(id), usuarioId: u.id } });
    if (!r.count) throw new ErroNegocio('Sessão não encontrada.');
    await auditar('sessao.encerrada', { usuarioId: u.id, alvo: id, ip: await ipAtual() });
    refresh();
  }, 'Sessão encerrada.');
}

export async function encerrarOutrasSessoesAcao() {
  return executar(async () => {
    const u = await exigirUsuario();
    const s = await sessaoAtual();
    const r = await db.sessao.deleteMany({ where: { usuarioId: u.id, NOT: { id: s?.id } } });
    await auditar('sessao.encerradas_outras', { usuarioId: u.id, ip: await ipAtual(), detalhes: { quantidade: r.count } });
    refresh();
    return r.count;
  }, 'As outras sessões foram encerradas.');
}

/** Administrador: derruba todas as sessões de um membro da equipe (ex.: celular perdido, desligamento). */
export async function encerrarSessoesDeAcao(usuarioId: string) {
  return executar(async () => {
    const { exigirPermissaoSensivel } = await import('@/server/auth');
    const adm = await exigirPermissaoSensivel('equipe');
    const alvo = z.string().uuid().parse(usuarioId);
    await somenteAdminMexeEmAdmin(adm.papel, alvo);
    const r = await db.sessao.deleteMany({ where: { usuarioId: alvo } });
    await auditar('sessao.encerradas_pelo_admin', { usuarioId: adm.id, alvo, ip: await ipAtual(), detalhes: { quantidade: r.count } });
    refresh();
  }, 'Sessões encerradas.');
}

/** Administrador: zera o 2FA de um membro que perdeu o celular e os códigos (ele configura de novo no próximo acesso). */
export async function redefinir2faDeAcao(usuarioId: string) {
  return executar(async () => {
    const { exigirPermissaoSensivel } = await import('@/server/auth');
    const adm = await exigirPermissaoSensivel('equipe');
    const alvo = z.string().uuid().parse(usuarioId);
    if (alvo === adm.id) throw new ErroNegocio('Para o seu próprio acesso use Minha conta › Segurança.');
    await somenteAdminMexeEmAdmin(adm.papel, alvo);
    await db.$transaction([
      db.usuario.update({ where: { id: alvo }, data: { totpSegredoCifrado: null, totpAtivoEm: null, totpUltimoPasso: null, codigosRecuperacao: [] } }),
      db.sessao.deleteMany({ where: { usuarioId: alvo } }),
    ]);
    await auditar('2fa.redefinido_pelo_admin', { usuarioId: adm.id, alvo, ip: await ipAtual() });
    refresh();
  }, 'Verificação em duas etapas redefinida. O funcionário vai configurar de novo no próximo acesso.');
}

export async function sairDeTodasAcao() {
  const u = await exigirUsuario();
  await db.sessao.deleteMany({ where: { usuarioId: u.id } });
  await auditar('sessao.sair_de_todas', { usuarioId: u.id, ip: await ipAtual() });
  await sair();
  redirect('/entrar');
}
