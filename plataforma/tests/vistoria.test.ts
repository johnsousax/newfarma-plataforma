// Vistoria completa NexusUp — provas de conceito (PoC) dos achados.
// Cada teste EXECUTA o ataque e exige o comportamento SEGURO: antes da correção falha (prova a falha);
// depois da correção passa (reteste "antes → depois"). Banco de teste isolado, dados fictícios.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';

vi.mock('next/cache', () => ({ refresh: () => {}, revalidatePath: () => {}, updateTag: () => {}, revalidateTag: () => {} }));
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), connection: async () => {} }));

import { db } from '@/server/db';
import { cifrar, sha256 } from '@/server/cripto';
import { adicionarItem, carrinhoAtual } from '@/server/carrinho';
import { criarPedido, avancarStatus, cancelarPedido, confirmarPix } from '@/server/pedidos';
import { enviarReceita, avaliarReceita } from '@/server/receitas';
import { cotar, memorizarBairroCep } from '@/server/frete';
import { receberCompra } from '@/server/admin/operacoes';
import { conferirSegundoFator, hashCodigosRecuperacao, entrar } from '@/server/auth';
import { salvarMatriz, restaurarPadrao } from '@/server/permissoes';
import { novoSegredo, novosCodigosRecuperacao } from '@/server/totp';
import { destinoSeguro, linkInternoSeguro } from '@/lib/url';
import { pagamentosSimulados } from '@/server/integracoes';
import { verificarCamposAssistente } from '@/server/assistente/regras';
import { cancelarPedidoAcao } from '@/app/acoes/pedidos';
import { cancelarPedidoAdmin, salvarMembroEquipe, salvarEvolutionAcao } from '@/app/acoes/admin';
import { trocarSenha, cadastrarAcao } from '@/app/acoes/conta';
import { enviarPosicaoAcao } from '@/app/acoes/entregador';
import { motoboyPorToken } from '@/server/entregas';
import { logar, deslogar, usuario, produto, lojaPaulista, definirEstoque, esvaziarCarrinho } from './ajuda';

const SENHA = process.env.DEMO_PASSWORD!;
const CLIENTE = 'cliente@farmacia.local';
const ATEND = 'atendente@farmacia.local';
const GERENTE = 'gerente@farmacia.local';
const FARM = 'farmaceutico@farmacia.local';
const ADMIN = 'admin@farmacia.local';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...crypto.randomBytes(300)]);
const jar = () => (globalThis as unknown as { __jar: Map<string, string> }).__jar;

beforeEach(async () => {
  deslogar();
  await esvaziarCarrinho((await usuario(CLIENTE)).id);
  await db.limiteTaxa.deleteMany({});
});
afterEach(() => { vi.unstubAllEnvs(); });

/** Pedido de MIP, pago por PIX, com retirada na matriz. */
async function pedidoPago(opcoes: { pontos?: number; email?: string } = {}) {
  const cliente = await logar(opcoes.email ?? CLIENTE);
  const loja = await lojaPaulista();
  const p = await produto({ classificacao: 'MIP' });
  await definirEstoque(p.id, loja.id, 50);
  await esvaziarCarrinho(cliente.id);
  await adicionarItem(p.id, 15);
  const { pedido, pagamento } = await criarPedido(await usuario(opcoes.email ?? CLIENTE), (await carrinhoAtual())!, { modalidade: 'RETIRADA', lojaId: loja.id, pontos: opcoes.pontos, pagamento: { metodo: 'PIX' } }, 'ip');
  await confirmarPix(pagamento!.id, 'teste');
  return { pedido, cliente, loja, produtoId: p.id };
}

async function outraLoja() {
  return db.loja.upsert({
    where: { slug: 'loja-b-vistoria' }, update: {},
    create: { nome: 'Loja B (vistoria)', slug: 'loja-b-vistoria', cnpj: '00.000.000/0002-00', telefone: '98911110000', cep: '65000000', logradouro: 'Rua B', numero: '1', bairro: 'Centro', cidade: 'São Luís', uf: 'MA', horario: '8h–18h', faixasCep: ['65000-65109'] },
  });
}

describe('V01–V03 · controle de acesso', () => {
  it('V01 atendente NÃO cancela pedido pago pela ação do cliente (porta lateral)', async () => {
    const { pedido } = await pedidoPago();
    await logar(ATEND);
    const r = await cancelarPedidoAcao(pedido.id);
    expect(r.ok).toBe(false);
    expect((await db.pedido.findUniqueOrThrow({ where: { id: pedido.id } })).status).toBe('PAGO');
  });

  it('V02 gerente/farmacêutico da loja A NÃO mexe em pedido ou receita da loja B', async () => {
    const b = await outraLoja();
    const { pedido } = await pedidoPago();
    await db.pedido.update({ where: { id: pedido.id }, data: { lojaId: b.id } });
    await logar(GERENTE);
    expect((await cancelarPedidoAdmin(pedido.id, 'teste de isolamento')).ok).toBe(false);
    expect((await db.pedido.findUniqueOrThrow({ where: { id: pedido.id } })).status).toBe('PAGO');
  });

  it('V03 gerente com "equipe" delegada NÃO se promove a administrador', async () => {
    const adm = await usuario(ADMIN);
    await salvarMatriz({ equipe: ['GERENTE'] }, adm.id);
    try {
      const g = await logar(GERENTE);
      const f = new FormData();
      f.set('id', g.id); f.set('nome', g.nome); f.set('email', g.email); f.set('papel', 'ADMIN');
      const r = await salvarMembroEquipe(null, f);
      expect(r.ok).toBe(false);
      expect((await usuario(GERENTE)).papel).toBe('GERENTE');
    } finally {
      await db.usuario.update({ where: { email: GERENTE }, data: { papel: 'GERENTE' } });
      await restaurarPadrao(adm.id);
    }
  });
});

describe('V04–V08 · lógica de negócio e corrida', () => {
  it('V04 cancelamentos simultâneos devolvem os pontos UMA vez', async () => {
    const c = await usuario(CLIENTE);
    await db.usuario.update({ where: { id: c.id }, data: { pontos: { increment: 1000 } } });
    const { pedido } = await pedidoPago({ pontos: 100 });
    expect(pedido.pontosUsados).toBe(100);
    const saldo = (await usuario(CLIENTE)).pontos;
    await Promise.allSettled(Array.from({ length: 8 }, () => cancelarPedido(pedido.id, 'corrida', { usuario: c }, 'ip')));
    expect((await usuario(CLIENTE)).pontos).toBe(saldo + 100);
    const estornos = await db.movimentoPontos.count({ where: { pedidoId: pedido.id, pontos: { gt: 0 } } });
    expect(estornos).toBe(1);
  });

  it('V05 separação simultânea baixa o estoque UMA vez', async () => {
    const { pedido, produtoId, loja } = await pedidoPago();
    const farm = await usuario(FARM);
    await Promise.allSettled([avancarStatus(farm, pedido.id, 'EM_SEPARACAO', 'ip'), avancarStatus(farm, pedido.id, 'EM_SEPARACAO', 'ip')]);
    const saidas = await db.movimentoEstoque.count({ where: { pedidoId: pedido.id, tipo: 'SAIDA_VENDA', produtoId, lojaId: loja.id } });
    expect(saidas).toBe(1);
  });

  it('V06 entrega confirmada duas vezes credita pontos UMA vez', async () => {
    const { pedido } = await pedidoPago();
    const farm = await usuario(FARM);
    await avancarStatus(farm, pedido.id, 'EM_SEPARACAO', 'ip');
    await avancarStatus(farm, pedido.id, 'PRONTO_PARA_RETIRADA', 'ip');
    await Promise.allSettled([avancarStatus(farm, pedido.id, 'ENTREGUE', 'ip'), avancarStatus(farm, pedido.id, 'ENTREGUE', 'ip')]);
    expect(await db.movimentoPontos.count({ where: { pedidoId: pedido.id, pontos: { gt: 0 } } })).toBe(1);
  });

  it('V07 cupom de primeira compra em rajada vale UMA vez', async () => {
    const email = `rajada-${crypto.randomUUID()}@teste.local`;
    await db.usuario.create({ data: { nome: 'Cliente Rajada', email, senhaHash: 'x' } });
    const u = await logar(email);
    const loja = await lojaPaulista();
    const p = await produto({ classificacao: 'MIP' });
    await definirEstoque(p.id, loja.id, 50);
    const cupom = await db.cupom.upsert({ where: { codigo: 'PRIMEIRAVISTORIA' }, update: { usos: 0, ativo: true }, create: { codigo: 'PRIMEIRAVISTORIA', descricao: 'teste', tipo: 'PERCENTUAL', valor: 10, primeiraCompra: true, usoPorCliente: 1 } });
    await adicionarItem(p.id, 1);
    const carrinho = (await carrinhoAtual())!;
    await db.carrinho.update({ where: { id: carrinho.id }, data: { cupomCodigo: cupom.codigo } });
    const comCupom = { ...(await carrinhoAtual())! };
    await Promise.allSettled(Array.from({ length: 5 }, () => criarPedido(u, comCupom, { modalidade: 'RETIRADA', lojaId: loja.id, pagamento: { metodo: 'PIX' } }, 'ip')));
    expect(await db.pedido.count({ where: { usuarioId: u.id, cupomId: cupom.id } })).toBeLessThanOrEqual(1);
  });

  it('V08 bairro digitado NÃO muda a taxa quando o CEP diz outro bairro', async () => {
    const loja = await lojaPaulista();
    const p = await produto({ classificacao: 'MIP' });
    await definirEstoque(p.id, loja.id, 50);
    memorizarBairroCep('65000999', 'Bairro Que Não Atendemos');
    const c = await cotar({ cep: '65000999', bairro: 'Sol e Mar' }, 5000, [{ produtoId: p.id, quantidade: 1 }]);
    const e = c.entregas.find((x) => x.modalidade === 'ENTREGA_PADRAO')!;
    expect(e.rotulo).not.toMatch(/Sol e Mar/);
  });
});

describe('V09–V11 · ANVISA', () => {
  async function pedidoAntimicrobiano(email = CLIENTE) {
    const cliente = await logar(email);
    const loja = await lojaPaulista();
    const amox = await produto({ principioAtivo: 'amoxicilina' });
    await definirEstoque(amox.id, loja.id, 10);
    await esvaziarCarrinho(cliente.id);
    await adicionarItem(amox.id, 1);
    const { pedido } = await criarPedido(await usuario(email), (await carrinhoAtual())!, { modalidade: 'RETIRADA', lojaId: loja.id }, 'ip');
    return { pedido, cliente: await usuario(email) };
  }
  const dadosReceita = () => ({ prescritor: 'Dr. Teste', registro: 'CRM-MA 123456', dataEmissao: new Date().toISOString().slice(0, 10) });

  it('V09 a mesma receita (mesmo arquivo) NÃO serve para dois pedidos', async () => {
    const a = await pedidoAntimicrobiano();
    await enviarReceita(a.cliente, a.pedido.id, new File([PNG], 'r.png', { type: 'image/png' }), dadosReceita(), 'ip');
    const b = await pedidoAntimicrobiano();
    await expect(enviarReceita(b.cliente, b.pedido.id, new File([PNG], 'r.png', { type: 'image/png' }), dadosReceita(), 'ip')).rejects.toThrow(/já foi usada|já utilizada/);
  });

  it('V10 farmacêutico NÃO aprova a receita do próprio pedido; administrador sem CRF não aprova', async () => {
    const { pedido, cliente } = await pedidoAntimicrobiano(FARM);
    const r = await enviarReceita(cliente, pedido.id, new File([new Uint8Array([...PNG.slice(0, 8), ...crypto.randomBytes(200)])], 'r.png', { type: 'image/png' }), dadosReceita(), 'ip');
    await expect(avaliarReceita(await usuario(FARM), r.id, true, '', 'ip')).rejects.toThrow(/própri/);
    await expect(avaliarReceita(await usuario(ADMIN), r.id, true, '', 'ip')).rejects.toThrow(/CRF/);
  });

  it('V11 receita que venceu depois da aprovação NÃO permite dispensar', async () => {
    const { pedido, cliente } = await pedidoAntimicrobiano();
    const r = await enviarReceita(cliente, pedido.id, new File([new Uint8Array([...PNG.slice(0, 8), ...crypto.randomBytes(200)])], 'r.png', { type: 'image/png' }), dadosReceita(), 'ip');
    await avaliarReceita(await usuario(FARM), r.id, true, '', 'ip');
    const { pagarPedido } = await import('@/server/pedidos');
    await pagarPedido(cliente, pedido.id, { metodo: 'CARTAO_CREDITO', token: 'tok_teste12345678', bandeira: 'Visa', final: '1111', parcelas: 1 }, 'ip');
    await db.receita.update({ where: { id: r.id }, data: { dataEmissao: new Date(Date.now() - 12 * 86_400_000) } });
    await expect(avancarStatus(await usuario(FARM), pedido.id, 'EM_SEPARACAO', 'ip')).rejects.toThrow(/vencida/);
  });
});

describe('V12–V18 · identidade e sessão', () => {
  it('V12 redirecionamento depois do login só para dentro do site', () => {
    for (const ruim of ['/\\evil.com', '/\\/evil.com', '/\t/evil.com', '//evil.com', 'https://evil.com', '/%5Cevil.com', '/\nevil']) expect(destinoSeguro(ruim, '/conta')).toBe('/conta');
    expect(destinoSeguro('/produto/x?y=1#z', '/conta')).toBe('/produto/x?y=1#z');
    expect(linkInternoSeguro('//evil.com/promo')).toBe(false);
    expect(linkInternoSeguro('/ofertas?c=1')).toBe(true);
  });

  it('V13 troca de senha tem limite de tentativas e NÃO libera ações sensíveis', async () => {
    await logar(CLIENTE, { protegido: false });
    const tentativa = (atual: string) => { const f = new FormData(); f.set('atual', atual); f.set('nova', SENHA); return trocarSenha(null, f); };
    const erros = [];
    for (let i = 0; i < 7; i++) erros.push((await tentativa('errada-' + i)).ok);
    const ultima = await tentativa('errada-x');
    expect(ultima.ok).toBe(false);
    if (!ultima.ok) expect(ultima.erro).toMatch(/Muitas tentativas/);
    await db.limiteTaxa.deleteMany({});
    expect((await tentativa(SENHA)).ok).toBe(true);
    const s = await db.sessao.findUniqueOrThrow({ where: { tokenHash: sha256(jar().get('fx_sessao')!) } });
    expect(s.reautenticadoEm).toBeNull();
  });

  it('V14 código de recuperação em requisições simultâneas vale UMA vez', async () => {
    const u = await usuario(GERENTE);
    const codigos = novosCodigosRecuperacao();
    await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: cifrar(novoSegredo()), totpAtivoEm: new Date(), codigosRecuperacao: hashCodigosRecuperacao(codigos) } });
    try {
      const r = await Promise.all(Array.from({ length: 5 }, () => conferirSegundoFator(u.id, codigos[0])));
      expect(r.filter(Boolean)).toHaveLength(1);
    } finally {
      await db.usuario.update({ where: { id: u.id }, data: { totpSegredoCifrado: null, totpAtivoEm: null, codigosRecuperacao: [] } });
    }
  });

  it('V15 conta bloqueada responde igual a senha errada (sem revelar que o e-mail existe)', async () => {
    const u = await usuario(ATEND);
    await db.usuario.update({ where: { id: u.id }, data: { bloqueadoAte: new Date(Date.now() + 600_000) } });
    try {
      await expect(entrar(ATEND, 'qualquer')).rejects.toThrow(/^E-mail ou senha inválidos\.$/);
      await expect(entrar('ninguem@farmacia.local', 'qualquer')).rejects.toThrow(/^E-mail ou senha inválidos\.$/);
    } finally {
      await db.usuario.update({ where: { id: u.id }, data: { bloqueadoAte: null, tentativasFalhas: 0 } });
    }
  });

  it('V16 cadastro NÃO revela se um CPF já está cadastrado', async () => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ nome: 'Pessoa Teste Enumeracao', email: `enum-${crypto.randomUUID()}@teste.local`, cpf: '529.982.247-25', telefone: '98999998888', nascimento: '1990-01-01', senha: 'SenhaForte12345', lgpd: 'on' })) f.set(k, v);
    const { indiceCpf } = await import('@/server/cripto');
    await db.usuario.updateMany({ where: { cpfHash: indiceCpf('52998224725') }, data: { cpfHash: null } });
    await db.usuario.update({ where: { email: 'cliente2@exemplo.com' }, data: { cpfHash: indiceCpf('52998224725') } });
    const r = await cadastrarAcao(null, f);
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.erro).not.toMatch(/CPF/);
  });

  it('V17 exportação LGPD não entrega segredo do 2FA nem índices internos', async () => {
    await logar(CLIENTE);
    const { GET } = await import('@/app/api/conta/exportar/route');
    const corpo = await (await GET()).text();
    for (const campo of ['totpSegredoCifrado', 'codigosRecuperacao', 'telefoneHash', 'totpUltimoPasso', 'senhaHash', 'cpfHash']) expect(corpo).not.toContain(`"${campo}"`);
  });

  it('V18 link de recuperação de senha nunca vai para o log em produção', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('RESEND_API_KEY', '');
    const espiao = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { enviarEmail } = await import('@/server/notificacoes');
    await enviarEmail('x@y.com', 'Redefinição', 'link secreto https://site/redefinir-senha?token=ABC').catch(() => null);
    expect(espiao.mock.calls.flat().join(' ')).not.toContain('token=ABC');
    espiao.mockRestore();
  });
});

describe('V19–V24 · integrações, entregador e configuração', () => {
  it('V19 pagamento simulado NUNCA vale em produção', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('PAGAMENTOS_SIMULADOS', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(pagamentosSimulados()).toBe(false);
  });

  it('V20 trocar o servidor do WhatsApp exige informar a chave de novo; endereço interno é recusado', async () => {
    await logar(ADMIN);
    const { salvarSegredo } = await import('@/server/integracoes');
    const adm = await usuario(ADMIN);
    await salvarSegredo('EVOLUTION_URL', 'https://evolution.exemplo.com', adm.id);
    await salvarSegredo('EVOLUTION_API_KEY', 'chave-secreta-original-123', adm.id);
    const f = new FormData(); f.set('url', 'https://atacante.exemplo.net'); f.set('chave', '');
    expect((await salvarEvolutionAcao(null, f)).ok).toBe(false);
    const g = new FormData(); g.set('url', 'https://10.0.0.5:8443'); g.set('chave', 'outra-chave-qualquer-1234');
    expect((await salvarEvolutionAcao(null, g)).ok).toBe(false);
    await db.integracao.deleteMany({ where: { chave: { in: ['EVOLUTION_URL', 'EVOLUTION_API_KEY'] } } });
  });

  it('V21 webhook do WhatsApp recusa corpo gigante mesmo sem Content-Length', async () => {
    const { salvarSegredo } = await import('@/server/integracoes');
    const token = 'tok-webhook-vistoria-1234567890';
    await salvarSegredo('WHATSAPP_WEBHOOK_TOKEN', token, (await usuario(ADMIN)).id);
    const { POST } = await import('@/app/api/whatsapp/webhook/route');
    const pedaco = new TextEncoder().encode('{"event":"x","data":"' + 'a'.repeat(1024 * 1024));
    let n = 0;
    const corpo = new ReadableStream({ pull(c) { if (n++ < 14) c.enqueue(pedaco); else { c.enqueue(new TextEncoder().encode('"}')); c.close(); } } });
    const r = await POST(new Request(`http://localhost/api/whatsapp/webhook?token=${token}`, { method: 'POST', body: corpo, duplex: 'half' } as RequestInit));
    expect(r.status).toBe(413);
    await db.integracao.deleteMany({ where: { chave: 'WHATSAPP_WEBHOOK_TOKEN' } });
  });

  it('V22 link de entregador sem validade NÃO funciona; token inventado não ocupa o banco', async () => {
    const m = await db.motoboy.create({ data: { nome: 'Moto Teste', telefone: '98988887777', token: crypto.randomBytes(18).toString('base64url'), tokenExpiraEm: null } });
    expect(await motoboyPorToken(m.token)).toBeNull();
    await db.motoboy.delete({ where: { id: m.id } });
    await enviarPosicaoAcao('tokeninventadotokeninventado1234', -2.5, -44.2);
    expect(await db.limiteTaxa.count({ where: { chave: { startsWith: 'pos:' } } })).toBe(0);
  });

  it('V23 recebimento de compra NÃO aceita mais do que foi pedido ao fornecedor', async () => {
    const g = await usuario(GERENTE);
    const compra = await db.pedidoCompra.findFirstOrThrow({ where: { status: 'ENVIADO' }, include: { itens: true } });
    const validade = new Date(Date.now() + 300 * 86_400_000);
    const lotes = compra.itens.map((i, n) => ({ itemId: i.id, codigo: `LOTEVIST${n}`, validade, quantidade: n === 0 ? i.quantidade + 500 : i.quantidade }));
    await expect(receberCompra(g, compra.id, 'NF-123', lotes)).rejects.toThrow(/pedid/);
  });

  it('V24 banco recusa saldo de pontos, usos de cupom e reserva negativos', async () => {
    const c = await usuario(CLIENTE);
    await expect(db.usuario.update({ where: { id: c.id }, data: { pontos: -1 } })).rejects.toThrow();
    const cup = await db.cupom.findFirstOrThrow();
    await expect(db.cupom.update({ where: { id: cup.id }, data: { usos: -1 } })).rejects.toThrow();
    const lote = await db.lote.findFirstOrThrow();
    await expect(db.lote.update({ where: { id: lote.id }, data: { reservado: -1 } })).rejects.toThrow();
  });

  it('V26 auditoria com detalhe de vários campos continua íntegra (JSONB reordena as chaves)', async () => {
    const { auditar, verificarCadeia } = await import('@/server/auditoria');
    await auditar('vistoria.multichave', { detalhes: { zeta: 1, numero: 42, total: 990, a: { y: 2, b: 1 } } });
    const v = await verificarCadeia();
    expect(v.integra).toBe(true);
  });

  it('V25 assistente: dose escondida em qualquer campo exibido é bloqueada', () => {
    const r = verificarCamposAssistente({
      resposta: 'É um analgésico.',
      medicamentos: [{ nome: 'Dipirona', principio_ativo: 'dipirona', concentracao: '500 mg — dois comprimidos de oito em oito horas', indicacao: 'dor', confianca: 'alta' }],
      informacoes: [], sugestao_sintoma: { sintoma: 'tome 500mg 3x/dia', principios_ativos: [] },
    });
    expect(r.ok).toBe(false);
  });
});
