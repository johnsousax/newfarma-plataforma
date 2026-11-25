import { describe, it, expect, afterEach } from 'vitest';
import { db } from '@/server/db';
import { cifrar, sha256, tokenAleatorio } from '@/server/cripto';
import { base32, codigoNoPasso, verificarCodigo, passoAtual, novoSegredo, novosCodigosRecuperacao } from '@/server/totp';
import { entrar, concluirSegundoFator, usuarioAtual, exigirPermissao, exigirPermissaoSensivel, confirmarIdentidade, limitarTaxa, hashCodigosRecuperacao, MSG_REAUTENTICAR } from '@/server/auth';
import { temPermissao } from '@/server/permissoes';
import { logar, deslogar, usuario } from './ajuda';

const SENHA = process.env.DEMO_PASSWORD!;
const GERENTE = 'gerente@farmacia.local';
const ATEND = 'atendente@farmacia.local';
const jar = () => (globalThis as unknown as { __jar: Map<string, string> }).__jar;

async function ativarTotp(email: string) {
  const segredo = novoSegredo();
  const codigos = novosCodigosRecuperacao();
  const u = await usuario(email);
  await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: cifrar(segredo), totpAtivoEm: new Date(), totpUltimoPasso: null, codigosRecuperacao: hashCodigosRecuperacao(codigos) } });
  return { segredo, codigos, id: u.id };
}
async function desativarTotp(email: string) {
  const u = await usuario(email);
  await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: null, totpAtivoEm: null, totpUltimoPasso: null, codigosRecuperacao: [], tentativasFalhas: 0, bloqueadoAte: null } });
}

afterEach(async () => {
  deslogar();
  delete process.env.EXIGIR_2FA_EQUIPE;
  process.env.EXIGIR_2FA_EQUIPE = '0';
  await db.limiteTaxa.deleteMany({});
});

describe('TOTP (RFC 6238)', () => {
  it('bate com os vetores oficiais da RFC (SHA-1, 6 dígitos)', () => {
    const s = base32(Buffer.from('12345678901234567890'));
    expect(s).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(codigoNoPasso(s, Math.floor(59 / 30))).toBe('287082');
    expect(codigoNoPasso(s, Math.floor(1111111109 / 30))).toBe('081804');
    expect(codigoNoPasso(s, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('aceita ±1 passo de relógio e recusa código já usado', () => {
    const s = novoSegredo();
    const agora = Date.now();
    const p = passoAtual(agora);
    expect(verificarCodigo(s, codigoNoPasso(s, p - 1), null, agora)).toBe(p - 1);
    expect(verificarCodigo(s, codigoNoPasso(s, p - 2), null, agora)).toBeNull();
    expect(verificarCodigo(s, codigoNoPasso(s, p), p, agora)).toBeNull(); // reuso
    expect(verificarCodigo(s, '12345', null, agora)).toBeNull();
  });
});

describe('login em duas etapas', () => {
  it('senha certa não basta: a sessão só vale depois do código', async () => {
    const { segredo } = await ativarTotp(GERENTE);
    try {
      const r = await entrar(GERENTE, SENHA);
      expect(r.precisaSegundoFator).toBe(true);
      expect(await usuarioAtual()).toBeNull();
      await expect(concluirSegundoFator('000000')).rejects.toThrow(/incorreto/);
      const tokenPendente = jar().get('fx_sessao');
      const ok = await concluirSegundoFator(codigoNoPasso(segredo, passoAtual()));
      expect(ok.papel).toBe('GERENTE');
      expect(jar().get('fx_sessao')).not.toBe(tokenPendente); // token trocado (sem fixação de sessão)
      expect(await db.sessao.findUnique({ where: { tokenHash: sha256(tokenPendente!) } })).toBeNull();

      // O mesmo código não serve para um segundo login
      deslogar();
      await entrar(GERENTE, SENHA);
      await expect(concluirSegundoFator(codigoNoPasso(segredo, passoAtual()))).rejects.toThrow(/incorreto/);
    } finally { await desativarTotp(GERENTE); }
  });

  it('código de recuperação funciona uma única vez', async () => {
    const { codigos } = await ativarTotp(GERENTE);
    try {
      await entrar(GERENTE, SENHA);
      const r = await concluirSegundoFator(codigos[0].toLowerCase());
      expect(r.restantesRecuperacao).toBe(9);
      deslogar();
      await entrar(GERENTE, SENHA);
      await expect(concluirSegundoFator(codigos[0])).rejects.toThrow(/incorreto/);
    } finally { await desativarTotp(GERENTE); }
  });

  it('5 códigos errados derrubam a tentativa', async () => {
    await ativarTotp(GERENTE);
    try {
      await entrar(GERENTE, SENHA);
      for (let i = 0; i < 4; i++) await expect(concluirSegundoFator('111111')).rejects.toThrow(/incorreto/);
      await expect(concluirSegundoFator('111111')).rejects.toThrow(/5 vezes/);
      await expect(concluirSegundoFator('111111')).rejects.toThrow(/expirou/);
    } finally { await desativarTotp(GERENTE); }
  });

  it('equipe sem 2FA não usa o painel quando a política está ligada', async () => {
    process.env.EXIGIR_2FA_EQUIPE = '1';
    await logar(ATEND);
    await expect(exigirPermissao('pedidos')).rejects.toThrow(/duas etapas/);
    const { segredo } = await ativarTotp(ATEND);
    try {
      expect(segredo).toBeTruthy();
      deslogar();
      await logar(ATEND);
      await expect(exigirPermissao('pedidos')).resolves.toBeTruthy();
    } finally { await desativarTotp(ATEND); }
  });
});

describe('modo protegido e permissões finas', () => {
  it('ação sensível exige identidade confirmada nos últimos 15 minutos', async () => {
    await logar(GERENTE, { protegido: false });
    await expect(exigirPermissaoSensivel('financeiro')).rejects.toThrow(/Ação protegida|permissão/);
    await expect(exigirPermissaoSensivel('precos')).rejects.toThrow(MSG_REAUTENTICAR);
    await expect(confirmarIdentidade('senha-errada')).rejects.toThrow(/incorreta/);
    await confirmarIdentidade(SENHA);
    await expect(exigirPermissaoSensivel('precos')).resolves.toBeTruthy();
    // janela vencida
    const s = await db.sessao.findFirstOrThrow({ where: { tokenHash: sha256(jar().get('fx_sessao')!) } });
    await db.sessao.update({ where: { id: s.id }, data: { reautenticadoEm: new Date(Date.now() - 16 * 60_000) } });
    await expect(exigirPermissaoSensivel('precos')).rejects.toThrow(MSG_REAUTENTICAR);
  });

  it('cargos padrão: atendente não mexe em preço, estoque nem cancela', async () => {
    for (const p of ['precos', 'ajusteEstoque', 'cancelarPedido', 'cancelarNota', 'exportar'] as const) expect(await temPermissao('ATENDENTE', p)).toBe(false);
    expect(await temPermissao('ATENDENTE', 'sangria')).toBe(true);
    expect(await temPermissao('GERENTE', 'precos')).toBe(true);
    expect(await temPermissao('ADMIN', 'cancelarNota')).toBe(true);
  });
});

describe('sessões e limite de tentativas', () => {
  it('limite de tentativas é compartilhado (no banco), não por instância', async () => {
    await limitarTaxa('teste:x', 2, 60_000);
    await limitarTaxa('teste:x', 2, 60_000);
    await expect(limitarTaxa('teste:x', 2, 60_000)).rejects.toThrow(/Muitas tentativas/);
    expect((await db.limiteTaxa.findUniqueOrThrow({ where: { chave: 'teste:x' } })).contagem).toBe(3);
    // janela vencida recomeça a contagem
    await db.limiteTaxa.update({ where: { chave: 'teste:x' }, data: { expiraEm: new Date(Date.now() - 1000) } });
    await expect(limitarTaxa('teste:x', 2, 60_000)).resolves.toBeUndefined();
  });

  it('sessão da equipe expira por inatividade; a de cliente não', async () => {
    const g = await usuario(GERENTE);
    const t = tokenAleatorio();
    await db.sessao.create({ data: { tokenHash: sha256(t), usuarioId: g.id, expiraEm: new Date(Date.now() + 3_600_000), ultimoUsoEm: new Date(Date.now() - 3 * 3_600_000) } });
    jar().set('fx_sessao', t);
    expect(await usuarioAtual()).toBeNull();
    expect(await db.sessao.findUnique({ where: { tokenHash: sha256(t) } })).toBeNull();
  });
});
