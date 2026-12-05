'use server';
import { refresh, updateTag } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/server/db';
import { executar, ErroNegocio } from '@/server/erros';
import { exigirPermissao, exigirPermissaoSensivel, exigirReautenticacao, ipAtual, lojaDoUsuario, garantirLoja } from '@/server/auth';
import { temPermissao } from '@/server/permissoes';
import { auditar } from '@/server/auditoria';
import { avancarStatus, cancelarPedido } from '@/server/pedidos';
import { avaliarReceita } from '@/server/receitas';
import { entrada } from '@/server/estoque';
import { hashSenha } from '@/server/cripto';
import { validarSenhaForte } from '@/server/auth';
import { criarCompra, enviarCompra, receberCompra, abrirCaixa, fecharCaixa, movimentarCaixa, venderBalcao } from '@/server/admin/operacoes';
import { REGRAS } from '@/lib/dominio';
import { normalizar, slugificar } from '@/lib/texto';
import { linkInternoSeguro } from '@/lib/url';
import { Classificacao, TipoMedicamento, StatusPedido, MetodoPagamento, Papel } from '@/generated/prisma/enums';

const uuid = z.string().uuid();
const ASSINATURA_IMG: Record<string, number[]> = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
/** "12,90" ou "12.90" → 1290 centavos */
const reais = z.preprocess((v) => (v === '' || v == null ? undefined : Math.round(Number(String(v).replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '')) * 100)), z.number().int().min(0).max(100_000_00));
const reaisOpc = z.preprocess((v) => (v === '' || v == null ? null : v), reais.nullable());
const campos = (f: FormData) => Object.fromEntries([...f.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>;
const errosZod = (e: z.ZodError) => ({ ok: false as const, erro: 'Confira os campos destacados.', campos: Object.fromEntries(e.issues.map((i) => [String(i.path[0]), i.message])) });

// ─────────────── Pedidos e receitas ───────────────

export async function avancarPedido(pedidoId: string, status: string) {
  return executar(async () => {
    const u = await exigirPermissao('pedidos');
    await avancarStatus(u, uuid.parse(pedidoId), z.enum(StatusPedido).parse(status), await ipAtual());
    refresh();
  }, 'Status atualizado');
}

export async function cancelarPedidoAdmin(pedidoId: string, motivo: string) {
  return executar(async () => {
    await exigirPermissao('pedidos');
    const u = await exigirPermissaoSensivel('cancelarPedido');
    const m = z.string().trim().min(5, 'Informe o motivo do cancelamento').max(200).parse(motivo);
    await cancelarPedido(uuid.parse(pedidoId), m, { usuario: u }, await ipAtual());
    refresh();
  }, 'Pedido cancelado');
}

export async function avaliarReceitaAcao(receitaId: string, aprovada: boolean, observacao: string) {
  return executar(async () => {
    const u = await exigirPermissao('receitas');
    await avaliarReceita(u, uuid.parse(receitaId), aprovada, String(observacao ?? ''), await ipAtual());
    refresh();
  }, aprovada ? 'Receita aprovada' : 'Receita recusada');
}

// ─────────────── Produtos ───────────────

const produtoSchema = z.object({
  nome: z.string().trim().min(3).max(150),
  sku: z.string().trim().min(3).max(30),
  ean: z.string().trim().regex(/^\d{8,14}$/, 'EAN com 8 a 14 dígitos').optional().or(z.literal('')),
  descricaoCurta: z.string().trim().min(3).max(200),
  descricao: z.string().trim().min(10).max(5000),
  marcaNome: z.string().trim().min(2, 'Informe a marca').max(60), categoriaId: uuid,
  classificacao: z.enum(Classificacao), tipo: z.enum(TipoMedicamento),
  principioAtivo: z.string().trim().max(150).optional(), concentracao: z.string().trim().max(50).optional(),
  formaFarmaceutica: z.string().trim().max(80).optional(), apresentacao: z.string().trim().max(80).optional(),
  registroAnvisa: z.string().trim().max(20).optional(),
  indicacoes: z.string().max(3000).optional(), contraindicacoes: z.string().max(3000).optional(), modoDeUsar: z.string().max(3000).optional(), advertencias: z.string().max(3000).optional(),
  preco: reais.refine((v) => v > 0, 'Preço obrigatório'), precoDe: reaisOpc, pmc: reaisOpc, custo: reaisOpc,
  icone: z.string().trim().min(1).max(8), estoqueMinimo: z.coerce.number().int().min(0).max(10000),
  tags: z.string().max(300).optional(), ativo: z.string().optional(), destaque: z.string().optional(), motivoPreco: z.string().max(200).optional(),
  ncm: z.string().transform((t) => t.replace(/\D/g, '')).pipe(z.string().regex(/^(\d{8})?$/, 'NCM com 8 dígitos')).optional(),
  cest: z.string().transform((t) => t.replace(/\D/g, '')).pipe(z.string().regex(/^(\d{7})?$/, 'CEST com 7 dígitos')).optional(),
  cfop: z.string().transform((t) => t.replace(/\D/g, '')).pipe(z.string().regex(/^([1-7]\d{3})?$/, 'CFOP com 4 dígitos')).optional(),
  cstIcms: z.string().trim().max(3).optional(), origemFiscal: z.coerce.number().int().min(0).max(8).optional(), unidade: z.string().trim().max(6).optional(),
});

export async function salvarProduto(_: unknown, form: FormData) {
  const p = produtoSchema.safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  const r = await executar(async () => {
    const u = await exigirPermissao('produtos');
    const d = p.data;
    const regra = REGRAS[d.classificacao];
    // Validações sanitárias e de preço (CMED)
    if (regra.medicamento) {
      if ((d.registroAnvisa ?? '').replace(/\D/g, '').length !== 13) throw new ErroNegocio('Medicamentos exigem registro ANVISA com 13 dígitos.');
      if (!d.principioAtivo) throw new ErroNegocio('Medicamentos exigem princípio ativo (DCB).');
      if (!d.pmc) throw new ErroNegocio('Informe o PMC (preço máximo ao consumidor — tabela CMED).');
      if (d.preco > d.pmc) throw new ErroNegocio('O preço de venda não pode ultrapassar o PMC (CMED).');
      if (d.tipo === 'NAO_SE_APLICA') throw new ErroNegocio('Informe se o medicamento é referência, genérico ou similar.');
    }
    if (d.precoDe && d.precoDe <= d.preco) throw new ErroNegocio('O preço "de" deve ser maior que o preço de venda.');
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    // Preço, preço "de", PMC e custo: permissão própria + identidade confirmada (fraude de preço)
    const anteriorPrecos = id ? await db.produto.findUnique({ where: { id }, select: { preco: true, precoDe: true, pmc: true, custo: true } }) : null;
    const mexeuPreco = !anteriorPrecos || anteriorPrecos.preco !== d.preco || anteriorPrecos.precoDe !== d.precoDe || anteriorPrecos.pmc !== d.pmc || anteriorPrecos.custo !== d.custo;
    if (mexeuPreco) {
      if (!(await temPermissao(u.papel, 'precos'))) throw new ErroNegocio('Seu cargo não pode alterar preços. Peça ao gerente.', 403);
      await exigirReautenticacao();
    }
    const marca = (await db.marca.findFirst({ where: { nome: { equals: d.marcaNome, mode: 'insensitive' } } }))
      ?? (await db.marca.create({ data: { nome: d.marcaNome, slug: `${slugificar(d.marcaNome)}-${Date.now().toString(36).slice(-4)}` } }));
    const categoria = await db.categoria.findUniqueOrThrow({ where: { id: d.categoriaId } });
    const tags = (d.tags ?? '').split(',').map((t) => normalizar(t)).filter(Boolean).slice(0, 15);
    const dados = {
      nome: d.nome, sku: d.sku.toUpperCase(), ean: d.ean || null, descricaoCurta: d.descricaoCurta, descricao: d.descricao, marcaId: marca.id, categoriaId: d.categoriaId,
      classificacao: d.classificacao, tipo: regra.medicamento ? d.tipo : 'NAO_SE_APLICA' as const, principioAtivo: d.principioAtivo || null, concentracao: d.concentracao || null,
      formaFarmaceutica: d.formaFarmaceutica || null, apresentacao: d.apresentacao || null, registroAnvisa: regra.medicamento ? (d.registroAnvisa ?? '').replace(/\D/g, '') : null,
      indicacoes: d.indicacoes || null, contraindicacoes: d.contraindicacoes || null, modoDeUsar: d.modoDeUsar || null, advertencias: d.advertencias || null,
      preco: d.preco, precoDe: d.precoDe, pmc: d.pmc, custo: d.custo, icone: d.icone, estoqueMinimo: d.estoqueMinimo, tags,
      ativo: d.ativo === 'on', destaque: d.destaque === 'on',
      ncm: d.ncm || null, cest: d.cest || null, cfop: d.cfop || null, cstIcms: d.cstIcms || null, origemFiscal: d.origemFiscal ?? 0, unidade: (d.unidade || 'UN').toUpperCase(),
      busca: normalizar([d.nome, marca.nome, d.principioAtivo ?? '', categoria.nome, ...tags].join(' ')),
    };
    try {
      if (id) {
        const anterior = await db.produto.findUniqueOrThrow({ where: { id } });
        await db.$transaction(async (tx) => {
          await tx.produto.update({ where: { id }, data: dados });
          if (anterior.preco !== d.preco) await tx.historicoPreco.create({ data: { produtoId: id, precoAnterior: anterior.preco, precoNovo: d.preco, usuarioId: u.id, motivo: d.motivoPreco || null } });
        });
        await auditar('produto.atualizado', { usuarioId: u.id, alvo: id, detalhes: anterior.preco !== d.preco ? { precoDe: anterior.preco, precoPara: d.preco } : undefined });
        return id;
      }
      const novo = await db.produto.create({ data: { ...dados, slug: `${slugificar(d.nome)}-${Date.now().toString(36)}` } });
      await auditar('produto.criado', { usuarioId: u.id, alvo: novo.id });
      return novo.id;
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'P2002') throw new ErroNegocio('Já existe produto com este SKU ou EAN.');
      throw e;
    }
  });
  if (!r.ok) return r;
  updateTag('catalogo');
  redirect(`/admin/produtos/${r.dados}?salvo=1`);
}

export async function alternarProdutoAtivo(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('produtos');
    const p = await db.produto.findUniqueOrThrow({ where: { id: uuid.parse(id) } });
    await db.produto.update({ where: { id: p.id }, data: { ativo: !p.ativo } });
    await auditar(p.ativo ? 'produto.desativado' : 'produto.ativado', { usuarioId: u.id, alvo: p.id });
    refresh();
  });
}

export async function criarMarca(_: unknown, form: FormData) {
  return executar(async () => {
    await exigirPermissao('produtos');
    const nome = z.string().trim().min(2).max(60).parse(form.get('nome'));
    await db.marca.create({ data: { nome, slug: slugificar(nome), fabricante: String(form.get('fabricante') ?? '') || null } });
    refresh();
  }, 'Marca criada');
}

// ─────────────── Estoque ───────────────

export async function entradaEstoque(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissao('estoque');
    const d = z.object({ produtoId: uuid, lojaId: uuid, codigo: z.string().trim().min(2).max(30), validade: z.coerce.date(), quantidade: z.coerce.number().int().min(1).max(100000), custo: reaisOpc, motivo: z.string().max(120).optional() }).parse(campos(form));
    const loja = lojaDoUsuario(u);
    if (loja && loja !== d.lojaId) throw new ErroNegocio('Você só pode movimentar o estoque da sua loja.');
    await db.$transaction((tx) => entrada(tx, { ...d, codigo: d.codigo.toUpperCase(), custoUnit: d.custo, usuarioId: u.id, motivo: d.motivo || 'Entrada manual' }));
    await auditar('estoque.entrada', { usuarioId: u.id, alvo: d.produtoId, detalhes: { loja: d.lojaId, lote: d.codigo, qtd: d.quantidade } });
    refresh();
  }, 'Entrada registrada');
}

export async function ajustarLote(_: unknown, form: FormData) {
  return executar(async () => {
    await exigirPermissao('estoque');
    const u = await exigirPermissaoSensivel('ajusteEstoque');
    const d = z.object({ loteId: uuid, tipo: z.enum(['AJUSTE_POSITIVO', 'AJUSTE_NEGATIVO', 'PERDA']), quantidade: z.coerce.number().int().min(1).max(100000), motivo: z.string().trim().min(5, 'Descreva o motivo').max(200) }).parse(campos(form));
    await db.$transaction(async (tx) => {
      const [l] = await tx.$queryRaw<{ id: string; produtoId: string; lojaId: string; quantidade: number; reservado: number }[]>`SELECT id, "produtoId", "lojaId", quantidade, reservado FROM "Lote" WHERE id = ${d.loteId} FOR UPDATE`;
      if (!l) throw new ErroNegocio('Lote não encontrado.');
      const loja = lojaDoUsuario(u);
      if (loja && loja !== l.lojaId) throw new ErroNegocio('Lote de outra loja.');
      const delta = d.tipo === 'AJUSTE_POSITIVO' ? d.quantidade : -d.quantidade;
      if (l.quantidade + delta < l.reservado) throw new ErroNegocio(`Não é possível baixar abaixo do reservado para pedidos (${l.reservado} un.).`);
      await tx.lote.update({ where: { id: l.id }, data: { quantidade: { increment: delta } } });
      await tx.movimentoEstoque.create({ data: { produtoId: l.produtoId, lojaId: l.lojaId, loteId: l.id, tipo: d.tipo, quantidade: d.quantidade, motivo: d.motivo, usuarioId: u.id } });
      await auditar('estoque.ajuste', { usuarioId: u.id, alvo: l.id, detalhes: { tipo: d.tipo, quantidade: d.quantidade, motivo: d.motivo } }, tx);
    });
    refresh();
  }, 'Ajuste registrado');
}

// ─────────────── Compras e fornecedores ───────────────

export async function criarCompraAcao(entradaDados: unknown) {
  const r = await executar(async () => {
    const u = await exigirPermissao('compras');
    const d = z.object({ fornecedorId: uuid, lojaId: uuid, observacao: z.string().max(300).optional(), itens: z.array(z.object({ produtoId: uuid, quantidade: z.number().int().min(0).max(100000), custoUnitario: z.number().int().min(0) })).max(300) }).parse(entradaDados);
    return (await criarCompra(u, d)).id;
  });
  if (!r.ok) return r;
  redirect(`/admin/compras/${r.dados}`);
}

export async function enviarCompraAcao(id: string) {
  return executar(async () => { const u = await exigirPermissao('compras'); await enviarCompra(u, uuid.parse(id)); refresh(); }, 'Pedido enviado ao fornecedor');
}

export async function cancelarCompraAcao(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('compras');
    const r = await db.pedidoCompra.updateMany({ where: { id: uuid.parse(id), status: { in: ['RASCUNHO', 'ENVIADO'] } }, data: { status: 'CANCELADO' } });
    if (!r.count) throw new ErroNegocio('Este pedido não pode ser cancelado.');
    await auditar('compra.cancelada', { usuarioId: u.id, alvo: id });
    refresh();
  });
}

export async function receberCompraAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissao('compras');
    const c = campos(form);
    const itens = Object.keys(c).filter((k) => k.startsWith('lote_')).map((k) => {
      const itemId = k.slice(5);
      return { itemId, codigo: c[k], validade: new Date(c[`validade_${itemId}`]), quantidade: Number(c[`qtd_${itemId}`]) };
    });
    if (itens.some((i) => Number.isNaN(i.validade.getTime()))) throw new ErroNegocio('Validade inválida em algum item.');
    await receberCompra(u, uuid.parse(c.id), c.notaFiscal ?? '', itens);
    refresh();
  }, 'Mercadoria recebida e lançada no estoque');
}

export async function salvarFornecedor(_: unknown, form: FormData) {
  const p = z.object({
    razaoSocial: z.string().trim().min(3).max(150), nomeFantasia: z.string().trim().min(2).max(80),
    cnpj: z.string().trim().regex(/^\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}$/, 'CNPJ inválido'),
    email: z.string().trim().email('E-mail inválido').optional().or(z.literal('')), telefone: z.string().max(20).optional(), contato: z.string().max(80).optional(),
    prazoEntregaDias: z.coerce.number().int().min(0).max(90),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('compras');
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const dados = { ...p.data, email: p.data.email || null };
    try {
      if (id) await db.fornecedor.update({ where: { id }, data: dados });
      else await db.fornecedor.create({ data: dados });
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'P2002') throw new ErroNegocio('CNPJ já cadastrado.');
      throw e;
    }
    await auditar('fornecedor.salvo', { usuarioId: u.id, detalhes: { cnpj: p.data.cnpj } });
    refresh();
  }, 'Fornecedor salvo');
}

// ─────────────── Marketing ───────────────

const data = z.preprocess((v) => (v ? new Date(String(v)) : undefined), z.date().optional());

export async function salvarCupom(_: unknown, form: FormData) {
  const p = z.object({
    codigo: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Use 3 a 20 letras/números'), descricao: z.string().trim().min(3).max(120),
    tipo: z.enum(['PERCENTUAL', 'VALOR_FIXO', 'FRETE_GRATIS']), valor: z.string().optional(), minimoPedido: reaisOpc,
    usoMaximo: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(1).nullable()), usoPorCliente: z.coerce.number().int().min(1).max(100),
    primeiraCompra: z.string().optional(), fim: data,
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    const d = p.data;
    const valor = d.tipo === 'PERCENTUAL' ? z.coerce.number().int().min(1).max(90).parse(d.valor) : d.tipo === 'VALOR_FIXO' ? reais.parse(d.valor) : 0;
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const dados = { codigo: d.codigo, descricao: d.descricao, tipo: d.tipo, valor, minimoPedido: d.minimoPedido ?? 0, usoMaximo: d.usoMaximo, usoPorCliente: d.usoPorCliente, primeiraCompra: d.primeiraCompra === 'on', fim: d.fim ?? null };
    try {
      if (id) await db.cupom.update({ where: { id }, data: dados });
      else await db.cupom.create({ data: dados });
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'P2002') throw new ErroNegocio('Já existe um cupom com este código.');
      throw e;
    }
    await auditar(id ? 'cupom.editado' : 'cupom.criado', { usuarioId: u.id, detalhes: { codigo: d.codigo } });
    refresh();
  }, 'Cupom salvo');
}

export async function salvarPromocao(_: unknown, form: FormData) {
  const p = z.object({
    nome: z.string().trim().min(3).max(100), tipo: z.enum(['PERCENTUAL', 'LEVE_PAGUE']),
    percentual: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(80).optional()),
    leve: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(2).max(10).optional()),
    pague: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(9).optional()),
    alvo: z.enum(['categoria', 'marca']), categoriaId: z.string().optional(), marcaId: z.string().optional(),
    inicio: z.coerce.date(), fim: z.coerce.date(),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    const d = p.data;
    if (d.fim <= d.inicio) throw new ErroNegocio('A data final deve ser depois da inicial.');
    if (d.tipo === 'PERCENTUAL' && !d.percentual) throw new ErroNegocio('Informe o percentual.');
    if (d.tipo === 'LEVE_PAGUE' && (!d.leve || !d.pague || d.pague >= d.leve)) throw new ErroNegocio('No "leve X pague Y", Y deve ser menor que X.');
    const categoriaId = d.alvo === 'categoria' ? uuid.parse(d.categoriaId) : null;
    const marcaId = d.alvo === 'marca' ? uuid.parse(d.marcaId) : null;
    const dados = { nome: d.nome, tipo: d.tipo, percentual: d.tipo === 'PERCENTUAL' ? d.percentual : null, leve: d.tipo === 'LEVE_PAGUE' ? d.leve : null, pague: d.tipo === 'LEVE_PAGUE' ? d.pague : null, categoriaId, marcaId, inicio: d.inicio, fim: d.fim };
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const promo = id ? await db.promocao.update({ where: { id }, data: dados }) : await db.promocao.create({ data: dados });
    await auditar(id ? 'promocao.editada' : 'promocao.criada', { usuarioId: u.id, alvo: promo.id });
    updateTag('catalogo');
    refresh();
  }, 'Promoção salva. A alteração já vale na loja.');
}

export async function salvarBanner(_: unknown, form: FormData) {
  const p = z.object({
    titulo: z.string().trim().min(3).max(80), subtitulo: z.string().max(160).optional(), textoBotao: z.string().trim().min(2).max(30),
    link: z.string().trim().refine(linkInternoSeguro, 'Use um caminho interno, ex.: /categoria/vitaminas'),
    corDe: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), corPara: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), ordem: z.coerce.number().int().min(0).max(99),
    svg: z.string().max(400_000).optional(),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    const { dimensoes, limparSvg } = await import('@/server/design/imagem');
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const d = p.data;
    const arte: { imagem?: Uint8Array<ArrayBuffer> | null; imagemMime?: string | null; svg?: string | null } = {};
    const arquivo = form.get('imagem');
    if (arquivo instanceof File && arquivo.size > 0) {
      if (arquivo.size > 3 * 1024 * 1024) throw new ErroNegocio('A imagem passa de 3 MB. Exporte em JPG ou WEBP com qualidade 85%.');
      const bytes = Buffer.from(await arquivo.arrayBuffer());
      const ass = ASSINATURA_IMG[arquivo.type];
      if (!ass || !ass.every((b, i) => bytes[i] === b)) throw new ErroNegocio('Envie JPG, PNG ou WEBP.');
      const dim = dimensoes(bytes);
      if (!dim) throw new ErroNegocio('Não consegui ler o tamanho da imagem.');
      const prop = dim.largura / dim.altura;
      if (dim.largura < 1200 || prop < 3 || prop > 3.4) throw new ErroNegocio(`A imagem tem ${dim.largura} × ${dim.altura} px. O padrão do site é 1600 × 500 px (proporção 3,2:1, mínimo 1200 px de largura).`);
      Object.assign(arte, { imagem: new Uint8Array(bytes), imagemMime: arquivo.type, svg: null });
    } else if (d.svg) {
      Object.assign(arte, { svg: limparSvg(d.svg), imagem: null, imagemMime: null });
    }
    const dados = { titulo: d.titulo, subtitulo: d.subtitulo || null, textoBotao: d.textoBotao, link: d.link, ordem: d.ordem, ...(d.corDe ? { corDe: d.corDe } : {}), ...(d.corPara ? { corPara: d.corPara } : {}), ...arte };
    if (id) await db.banner.update({ where: { id }, data: dados });
    else await db.banner.create({ data: { ...dados, icone: '' } });
    await auditar(id ? 'banner.editado' : 'banner.criado', { usuarioId: u.id, detalhes: { titulo: d.titulo, arte: arte.imagem ? 'imagem' : arte.svg ? 'ia' : 'padrao' } });
    refresh();
  }, 'Banner salvo');
}

export async function gerarBannerIA(briefing: unknown) {
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    const { limitarTaxa } = await import('@/server/auth');
    await limitarTaxa(`design:${u.id}`, 12, 60 * 60_000);
    const b = z.object({
      titulo: z.string().trim().min(3).max(80), subtitulo: z.string().max(160).optional(), cta: z.string().trim().min(2).max(30),
      oferta: z.string().max(60).optional(), tema: z.string().max(200).optional(), estilo: z.string().max(200).optional(),
      ajustes: z.string().max(400).optional(), svgAnterior: z.string().max(400_000).optional(),
    }).parse(briefing);
    const { criarBanner } = await import('@/server/design/agente');
    const r = await criarBanner(b);
    await auditar('banner.ia_gerado', { usuarioId: u.id, detalhes: { titulo: b.titulo } });
    return r;
  });
}

export async function excluirBanner(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    await db.banner.delete({ where: { id: uuid.parse(id) } });
    await auditar('banner.excluido', { usuarioId: u.id, alvo: id });
    refresh();
  });
}

export async function alternarMarketing(tipo: 'cupom' | 'promocao' | 'banner', id: string) {
  return executar(async () => {
    const u = await exigirPermissao('marketing');
    const i = uuid.parse(id);
    if (tipo === 'cupom') { const c = await db.cupom.findUniqueOrThrow({ where: { id: i } }); await db.cupom.update({ where: { id: i }, data: { ativo: !c.ativo } }); }
    if (tipo === 'promocao') { const c = await db.promocao.findUniqueOrThrow({ where: { id: i } }); await db.promocao.update({ where: { id: i }, data: { ativa: !c.ativa } }); }
    if (tipo === 'banner') { const c = await db.banner.findUniqueOrThrow({ where: { id: i } }); await db.banner.update({ where: { id: i }, data: { ativo: !c.ativo } }); }
    await auditar(`${tipo}.alternado`, { usuarioId: u.id, alvo: i });
    refresh();
  });
}

export async function moderarAvaliacao(id: string, status: 'APROVADA' | 'GUARDADA' | 'REJEITADA' | 'PENDENTE') {
  return executar(async () => {
    const u = await exigirPermissao('avaliacoes');
    const st = z.enum(['APROVADA', 'GUARDADA', 'REJEITADA', 'PENDENTE']).parse(status);
    await db.avaliacao.update({ where: { id: uuid.parse(id) }, data: { status: st } });
    await auditar('avaliacao.moderada', { usuarioId: u.id, alvo: id, detalhes: { status: st } });
    refresh();
  });
}

// ─────────────── PDV e caixa ───────────────

export async function abrirCaixaAcao(_: unknown, form: FormData) {
  return executar(async () => { const u = await exigirPermissao('pdv'); await abrirCaixa(u, reais.parse(form.get('valor') || '0')); refresh(); }, 'Caixa aberto');
}

export async function movimentarCaixaAcao(_: unknown, form: FormData) {
  return executar(async () => {
    await exigirPermissao('pdv');
    const u = await exigirPermissaoSensivel('sangria');
    await movimentarCaixa(u, z.enum(['SANGRIA', 'SUPRIMENTO']).parse(form.get('tipo')), reais.parse(form.get('valor')), String(form.get('descricao') ?? '').slice(0, 100));
    refresh();
  }, 'Movimento registrado');
}

export async function fecharCaixaAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissao('pdv');
    const r = await fecharCaixa(u, reais.parse(form.get('valor') || '0'));
    refresh();
    return r.diferenca;
  }, 'Caixa fechado');
}

export async function buscarProdutoPdv(q: string) {
  const u = await exigirPermissao('pdv');
  const t = normalizar(String(q ?? '')).slice(0, 60);
  if (t.length < 2) return [];
  const { lojaDoCaixa, caixaAberto } = await import('@/server/admin/operacoes');
  const lojaPdv = (await caixaAberto(u.id))?.lojaId ?? (await lojaDoCaixa(u)) ?? undefined;
  const produtos = await db.produto.findMany({
    where: { ativo: true, OR: [{ busca: { contains: t } }, { ean: t }, { sku: t.toUpperCase() }] },
    take: 8, orderBy: { vendas: 'desc' },
    select: { id: true, nome: true, preco: true, icone: true, classificacao: true, ean: true, lotes: { where: { lojaId: lojaPdv, validade: { gt: new Date() } }, select: { quantidade: true, reservado: true } } },
  });
  return produtos.map(({ lotes, ...p }) => ({ ...p, disponivel: lotes.reduce((s, l) => s + l.quantidade - l.reservado, 0) }));
}

export async function finalizarVendaPdv(dados: unknown) {
  return executar(async () => {
    const u = await exigirPermissao('pdv');
    const d = z.object({
      itens: z.array(z.object({ produtoId: uuid, quantidade: z.number().int().min(1).max(100) })).min(1).max(100),
      metodo: z.enum(MetodoPagamento), valorRecebido: z.number().int().min(0).optional(),
      cpf: z.string().transform((s) => s.replace(/\D/g, '')).optional(), receitaConferida: z.boolean().optional(), registroPrescritor: z.string().max(30).optional(),
      vendedorId: uuid.optional(), contaCrediarioId: uuid.optional(), orcamentoId: uuid.optional(),
    }).parse(dados);
    // Controlado (Portaria 344/98) no balcão: identidade do farmacêutico confirmada
    const controlados = await db.produto.count({ where: { id: { in: d.itens.map((i) => i.produtoId) }, classificacao: 'CONTROLADO' } });
    if (controlados) await exigirReautenticacao();
    if (d.metodo === 'CREDIARIO' || d.metodo === 'CONVENIO') await exigirPermissao('venderCrediario');
    const r = await venderBalcao(u, { ...d, cpf: d.cpf || undefined });
    let nota: string | null = null;
    const { configuracoes } = await import('@/server/configuracoes');
    if ((await configuracoes()).fiscal.emitirAutomaticamente) {
      const { gerarNfce } = await import('@/server/fiscal/nfce');
      nota = await gerarNfce(r.id, u.id).then((n) => `NFC-e ${n.numero}`, (e: Error) => `NFC-e não gerada: ${e.message}`);
    }
    refresh();
    return { ...r, nota };
  });
}

// ─────────────── ANVISA ───────────────

export async function marcarTransmitidoSngpc(ids: string[]) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('anvisa');
    if (u.papel !== 'FARMACEUTICO' && u.papel !== 'ADMIN') throw new ErroNegocio('Somente o farmacêutico responsável transmite ao SNGPC.');
    const lista = z.array(uuid).max(500).parse(ids);
    const loja = lojaDoUsuario(u);
    // Só a escrituração da própria loja (V02)
    await db.escrituracao.updateMany({ where: { id: { in: lista }, ...(loja ? { lojaId: loja } : {}) }, data: { transmitidoSngpc: true } });
    await auditar('sngpc.transmitido', { usuarioId: u.id, detalhes: { quantidade: lista.length } });
    refresh();
  }, 'Registros marcados como transmitidos');
}

// ─────────────── Equipe e lojas ───────────────

export async function salvarMembroEquipe(_: unknown, form: FormData) {
  const p = z.object({
    nome: z.string().trim().min(5).max(120), email: z.string().trim().toLowerCase().email(),
    papel: z.enum(Papel).refine((x) => x !== 'CLIENTE', 'Escolha um papel da equipe'),
    lojaId: z.string().optional(), crf: z.string().trim().max(20).optional(), senha: z.string().optional(),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissaoSensivel('equipe');
    const d = p.data;
    if (d.papel === 'FARMACEUTICO' && !/^CRF-[A-Z]{2}\s?\d{3,7}$/i.test(d.crf ?? '')) throw new ErroNegocio('Farmacêutico exige CRF válido (ex.: CRF-MA 12345).');
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const lojaId = d.lojaId ? uuid.parse(d.lojaId) : null;
    // Escalada de privilégio (V03): só o Administrador cria/edita Administrador; ninguém muda o próprio cargo
    const alvo = id ? await db.usuario.findUnique({ where: { id }, select: { papel: true } }) : null;
    if (u.papel !== 'ADMIN' && (d.papel === 'ADMIN' || alvo?.papel === 'ADMIN')) throw new ErroNegocio('Somente o Administrador cria ou altera um Administrador.', 403);
    if (id === u.id && alvo && d.papel !== alvo.papel) throw new ErroNegocio('Você não pode alterar o seu próprio cargo.', 403);
    if (id) {
      if (id === u.id && d.papel !== 'ADMIN' && u.papel === 'ADMIN') throw new ErroNegocio('Você não pode remover seu próprio acesso de administrador.');
      await db.usuario.update({ where: { id }, data: { nome: d.nome, papel: d.papel, lojaId, crf: d.crf || null } });
      await db.sessao.deleteMany({ where: { usuarioId: id } }); // aplica a nova permissão imediatamente
    } else {
      validarSenhaForte(d.senha ?? '');
      if (await db.usuario.findUnique({ where: { email: d.email } })) throw new ErroNegocio('E-mail já cadastrado.');
      await db.usuario.create({ data: { nome: d.nome, email: d.email, papel: d.papel, lojaId, crf: d.crf || null, senhaHash: hashSenha(d.senha!), consentimentoLgpdEm: new Date() } });
    }
    await auditar('equipe.salvo', { usuarioId: u.id, detalhes: { email: d.email, papel: d.papel } });
    refresh();
  }, 'Membro da equipe salvo');
}

export async function alternarAtivoUsuario(id: string) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('equipe');
    if (id === u.id) throw new ErroNegocio('Você não pode desativar a si mesmo.');
    const alvo = await db.usuario.findUniqueOrThrow({ where: { id: uuid.parse(id) } });
    if (alvo.papel === 'ADMIN' && u.papel !== 'ADMIN') throw new ErroNegocio('Somente o Administrador desativa um Administrador.', 403);
    await db.usuario.update({ where: { id: alvo.id }, data: { ativo: !alvo.ativo } });
    if (alvo.ativo) await db.sessao.deleteMany({ where: { usuarioId: alvo.id } });
    await auditar(alvo.ativo ? 'usuario.desativado' : 'usuario.ativado', { usuarioId: u.id, alvo: alvo.id });
    refresh();
  });
}

export async function salvarLoja(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('lojas');
    const d = z.object({
      id: uuid, nome: z.string().trim().min(3).max(80), cnpj: z.string().trim().min(14).max(20),
      cep: z.string().transform((s) => s.replace(/\D/g, '')).refine((s) => s.length === 8, 'CEP inválido'),
      logradouro: z.string().trim().min(3).max(150), numero: z.string().trim().min(1).max(10), bairro: z.string().trim().min(2).max(80),
      cidade: z.string().trim().min(2).max(80), uf: z.string().trim().length(2).toUpperCase(),
      horario: z.string().trim().min(3).max(120), telefone: z.string().trim().min(8).max(20),
      faixasCep: z.string().max(300), aceitaExpressa: z.string().optional(), ativa: z.string().optional(),
    }).parse(campos(form));
    const faixas = d.faixasCep.split(/[,\s]+/).filter(Boolean);
    if (faixas.some((f) => !/^\d{5}(-\d{5})?$/.test(f))) throw new ErroNegocio('Faixas de CEP no formato 01000-01999, separadas por vírgula.');
    await db.loja.update({ where: { id: d.id }, data: { nome: d.nome, cnpj: d.cnpj, cep: d.cep, logradouro: d.logradouro, numero: d.numero, bairro: d.bairro, cidade: d.cidade, uf: d.uf, horario: d.horario, telefone: d.telefone.replace(/\D/g, ''), faixasCep: faixas, aceitaExpressa: d.aceitaExpressa === 'on', ativa: d.ativa === 'on' } });
    await auditar('loja.atualizada', { usuarioId: u.id, alvo: d.id });
    updateTag('lojas');
    refresh();
  }, 'Loja atualizada');
}

// ─────────────── Fotos de produto ───────────────


export async function enviarFotosProduto(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissao('produtos');
    const produtoId = uuid.parse(form.get('produtoId'));
    const arquivos = form.getAll('fotos').filter((f): f is File => f instanceof File && f.size > 0);
    if (!arquivos.length) throw new ErroNegocio('Escolha ao menos uma foto.');
    const atuais = await db.imagemProduto.count({ where: { produtoId } });
    if (atuais + arquivos.length > 8) throw new ErroNegocio('Máximo de 8 fotos por produto.');
    let ordem = atuais;
    for (const f of arquivos) {
      if (f.size > 2 * 1024 * 1024) throw new ErroNegocio(`"${f.name}" passa de 2 MB.`);
      const bytes = Buffer.from(await f.arrayBuffer());
      const ass = ASSINATURA_IMG[f.type];
      if (!ass || !ass.every((b, i) => bytes[i] === b)) throw new ErroNegocio(`"${f.name}" não é JPG, PNG ou WEBP válido.`);
      await db.imagemProduto.create({ data: { produtoId, mime: f.type, dados: new Uint8Array(bytes), tamanho: f.size, ordem: ordem++ } });
    }
    await auditar('produto.fotos', { usuarioId: u.id, alvo: produtoId, detalhes: { quantidade: arquivos.length } });
    refresh();
  }, 'Fotos enviadas');
}

export async function removerFotoProduto(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('produtos');
    const img = await db.imagemProduto.delete({ where: { id: uuid.parse(id) } });
    await auditar('produto.foto_removida', { usuarioId: u.id, alvo: img.produtoId });
    refresh();
  });
}

export async function tornarFotoPrincipal(id: string) {
  return executar(async () => {
    await exigirPermissao('produtos');
    const img = await db.imagemProduto.findUniqueOrThrow({ where: { id: uuid.parse(id) } });
    const todas = await db.imagemProduto.findMany({ where: { produtoId: img.produtoId }, orderBy: { ordem: 'asc' }, select: { id: true } });
    const nova = [img.id, ...todas.map((t) => t.id).filter((x) => x !== img.id)];
    await db.$transaction(nova.map((x, i) => db.imagemProduto.update({ where: { id: x }, data: { ordem: i } })));
    refresh();
  });
}

// ─────────────── Integrações (chaves guardadas cifradas no banco) ───────────────

export async function salvarChaveAnthropic(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('lojas');
    const { INTEGRACOES, salvarSegredo } = await import('@/server/integracoes');
    const { testarChave } = await import('@/server/assistente/ia');
    const chave = String(form.get('chave') ?? '').trim();
    if (!INTEGRACOES.ANTHROPIC_API_KEY.formato.test(chave)) throw new ErroNegocio('Cole a chave completa, que começa com "sk-ant-".');
    const t = await testarChave(chave);
    if (!t.ok) throw new ErroNegocio(`A Anthropic recusou a chave: ${t.erro}`);
    await salvarSegredo('ANTHROPIC_API_KEY', chave, u.id);
    refresh();
    return t.modelo;
  }, 'Chave validada e salva. O assistente já está ativo.');
}

export async function removerChaveAnthropic() {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('lojas');
    const { removerSegredo } = await import('@/server/integracoes');
    await removerSegredo('ANTHROPIC_API_KEY', u.id);
    refresh();
  }, 'Chave removida. As dúvidas voltam a ir direto para o farmacêutico.');
}

// ─────────────── Permissões e configurações (painel do dono) ───────────────

export async function salvarPermissoesAcao(matriz: Record<string, string[]>) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { salvarMatriz } = await import('@/server/permissoes');
    await salvarMatriz(z.record(z.string(), z.array(z.string())).parse(matriz), u.id);
    refresh();
  }, 'Permissões salvas. Valem a partir do próximo clique de cada pessoa.');
}

export async function restaurarPermissoesAcao() {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { restaurarPadrao } = await import('@/server/permissoes');
    await restaurarPadrao(u.id);
    refresh();
  }, 'Permissões padrão restauradas.');
}

/** O link do app do entregador vale 90 dias (renovado pelo painel). */
const validadeLinkMotoboy = () => new Date(Date.now() + 90 * 86_400_000);

const centavos = (v: FormDataEntryValue | null) => Math.round(Number(String(v ?? '0').replace(/\./g, '').replace(',', '.')) * 100) || 0;

export async function salvarConfiguracaoAcao(grupo: string, _: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel(grupo === 'entrega' ? 'lojas' : 'configuracoes');
    const { salvarConfiguracao, SCHEMAS } = await import('@/server/configuracoes');
    if (!(grupo in SCHEMAS)) throw new ErroNegocio('Grupo de configuração inválido.');
    const c = campos(form);
    const bool = (k: string) => form.get(k) === 'on';
    const valor: unknown = ({
      contato: { whatsapp: c.whatsapp ?? '', telefone: c.telefone ?? '', email: c.email ?? '', afe: c.afe ?? '', rtNome: c.rtNome ?? '', rtCrf: c.rtCrf ?? '' },
      assistente: { nome: c.nome, limiteDiario: c.limiteDiario, ativo: bool('ativo') },
      entrega: {
        ativa: bool('ativa'), somenteBairrosCadastrados: bool('somenteBairrosCadastrados'), retiradaAtiva: bool('retiradaAtiva'),
        taxaPadrao: centavos(form.get('taxaPadrao')), pedidoMinimo: centavos(form.get('pedidoMinimo')), freteGratisAcima: centavos(form.get('freteGratisAcima')),
        taxaMaxima: centavos(form.get('taxaMaxima')), prazoPadraoMinutos: c.prazoPadraoMinutos,
      },
      impressao: { larguraMm: Number(c.larguraMm), automatica: bool('automatica'), cabecalho: c.cabecalho ?? '', rodape: c.rodape ?? '', mostrarCpf: bool('mostrarCpf'), vias: c.vias },
      fiscal: {
        ambiente: c.ambiente, regime: c.regime, inscricaoEstadual: c.inscricaoEstadual ?? '', inscricaoMunicipal: c.inscricaoMunicipal ?? '', serieNfce: c.serieNfce,
        proximoNumeroNfce: c.proximoNumeroNfce, cscId: c.cscId ?? '', provedor: c.provedor, emitirAutomaticamente: bool('emitirAutomaticamente'),
      },
    } as Record<string, unknown>)[grupo];
    try {
      await salvarConfiguracao(grupo as never, valor, u.id);
    } catch (e) {
      if (e instanceof z.ZodError) throw new ErroNegocio(e.issues.map((i) => i.message).join(' · '));
      throw e;
    }
    refresh();
  }, 'Configuração salva');
}

// ─────────────── Entregas e motoboys ───────────────

/** Loja do usuário; para o dono (sem loja fixa), a primeira loja ativa. */
async function lojaPrincipal(u: { papel: string; lojaId: string | null }) {
  const id = u.lojaId ?? (await db.loja.findFirst({ where: { ativa: true, centroDistribuicao: false }, orderBy: { criadoEm: 'asc' }, select: { id: true } }))?.id;
  if (!id) throw new ErroNegocio('Cadastre uma loja primeiro.');
  return { id };
}

export async function salvarZonaAcao(_: unknown, form: FormData) {
  const p = z.object({ bairro: z.string().trim().min(2).max(80), taxa: z.string(), prazoMinutos: z.coerce.number().int().min(10).max(1440) }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('lojas');
    const loja = await lojaPrincipal(u);
    const { salvarZona } = await import('@/server/entregas');
    await salvarZona({ id: form.get('id') ? uuid.parse(form.get('id')) : null, lojaId: loja.id, bairro: p.data.bairro, taxa: centavos(p.data.taxa), prazoMinutos: p.data.prazoMinutos, ativo: form.get('inativo') !== 'on' }, u.id);
    refresh();
  }, 'Bairro salvo');
}

export async function excluirZonaAcao(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('lojas');
    const z0 = await db.zonaEntrega.findUniqueOrThrow({ where: { id: uuid.parse(id) }, select: { lojaId: true } });
    garantirLoja(u, z0.lojaId);
    await db.zonaEntrega.delete({ where: { id: uuid.parse(id) } });
    await auditar('zona.excluida', { usuarioId: u.id, alvo: id });
    refresh();
  });
}

export async function salvarLocalLojaAcao(_: unknown, form: FormData) {
  const p = z.object({ latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180) }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('lojas');
    const loja = await lojaPrincipal(u);
    await db.loja.update({ where: { id: loja.id }, data: p.data });
    await auditar('loja.localizacao', { usuarioId: u.id, alvo: loja.id });
    refresh();
  }, 'Localização da loja salva');
}

export async function salvarMotoboyAcao(_: unknown, form: FormData) {
  const p = z.object({
    nome: z.string().trim().min(2).max(80), telefone: z.string().transform((t) => t.replace(/\D/g, '')).pipe(z.string().min(10, 'Telefone com DDD').max(13)),
    veiculo: z.string().max(60).optional(), placa: z.string().max(10).optional(), taxaPorEntrega: z.string(),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  return executar(async () => {
    const u = await exigirPermissao('entregas');
    const { novoToken } = await import('@/server/entregas');
    const id = form.get('id') ? uuid.parse(form.get('id')) : null;
    const dados = { nome: p.data.nome, telefone: p.data.telefone, veiculo: p.data.veiculo || null, placa: p.data.placa?.toUpperCase() || null, taxaPorEntrega: centavos(p.data.taxaPorEntrega), ativo: form.get('inativo') !== 'on' };
    const m = id ? await db.motoboy.update({ where: { id }, data: dados }) : await db.motoboy.create({ data: { ...dados, token: novoToken(), tokenExpiraEm: validadeLinkMotoboy() } });
    await auditar(id ? 'motoboy.editado' : 'motoboy.criado', { usuarioId: u.id, alvo: m.id });
    refresh();
  }, 'Motoboy salvo');
}

export async function novoLinkMotoboyAcao(id: string) {
  return executar(async () => {
    const u = await exigirPermissao('entregas');
    const { novoToken } = await import('@/server/entregas');
    await db.motoboy.update({ where: { id: uuid.parse(id) }, data: { token: novoToken(), tokenExpiraEm: validadeLinkMotoboy() } });
    await auditar('motoboy.link_renovado', { usuarioId: u.id, alvo: id });
    refresh();
  }, 'Novo link gerado. O link antigo parou de funcionar.');
}

export async function despacharAcao(pedidoId: string, motoboyId: string) {
  return executar(async () => {
    const u = await exigirPermissao('entregas');
    const { despachar } = await import('@/server/entregas');
    const m = await despachar(u, uuid.parse(pedidoId), uuid.parse(motoboyId), await ipAtual());
    refresh();
    return { telefone: m.telefone, token: m.token };
  }, 'Pedido despachado');
}

// ─────────────── Notas fiscais ───────────────

export async function gerarNotaAcao(pedidoId: string) {
  return executar(async () => {
    const u = await exigirPermissao('notas');
    const { gerarNfce } = await import('@/server/fiscal/nfce');
    garantirLoja(u, (await db.pedido.findUniqueOrThrow({ where: { id: uuid.parse(pedidoId) }, select: { lojaId: true } })).lojaId);
    const n = await gerarNfce(uuid.parse(pedidoId), u.id);
    refresh();
    return n;
  }, 'NFC-e gerada');
}

export async function cancelarNotaAcao(id: string, justificativa?: string) {
  return executar(async () => {
    await exigirPermissao('notas');
    const u = await exigirPermissaoSensivel('cancelarNota');
    const { cancelarNota } = await import('@/server/fiscal/nfce');
    garantirLoja(u, (await db.notaFiscal.findUniqueOrThrow({ where: { id: uuid.parse(id) }, select: { pedido: { select: { lojaId: true } } } })).pedido.lojaId);
    await cancelarNota(uuid.parse(id), justificativa ?? '', u.id);
    refresh();
  }, 'Nota cancelada');
}

// ─────────────── Assistente de compras (IA) ───────────────

const TIPOS_ARQ_COMPRA = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/csv', 'text/plain', 'application/vnd.ms-excel'];

export async function assistenteComprasAcao(form: FormData) {
  return executar(async () => {
    const u = await exigirPermissao('compras');
    const { limitarTaxa } = await import('@/server/auth');
    await limitarTaxa(`compras-ia:${u.id}`, 40, 60 * 60_000);
    const texto = String(form.get('texto') ?? '').slice(0, 4000);
    const historico = z.array(z.object({ papel: z.enum(['usuario', 'assistente']), texto: z.string().max(8000) })).max(30).parse(JSON.parse(String(form.get('historico') || '[]')));
    const rascunho = form.get('rascunho') ? JSON.parse(String(form.get('rascunho'))) : null;
    let arquivo = null;
    const f = form.get('arquivo');
    if (f instanceof File && f.size > 0) {
      if (f.size > 5 * 1024 * 1024) throw new ErroNegocio('Arquivo acima de 5 MB.');
      const tipo = f.type || (f.name.endsWith('.csv') ? 'text/csv' : 'text/plain');
      if (!TIPOS_ARQ_COMPRA.includes(tipo)) throw new ErroNegocio('Envie foto (JPG/PNG), PDF, CSV ou TXT. Planilhas Excel: salve como CSV.');
      arquivo = { nome: f.name.slice(0, 80), tipo: tipo === 'application/vnd.ms-excel' ? 'text/csv' : tipo, bytes: Buffer.from(await f.arrayBuffer()) };
    }
    if (!texto.trim() && !arquivo) throw new ErroNegocio('Escreva, fale ou envie um arquivo.');
    const loja = await lojaPrincipal(u);
    const { conversarCompras } = await import('@/server/compras/assistente');
    const r = await conversarCompras(loja.id, historico, texto, arquivo, rascunho);
    await auditar('compras.assistente', { usuarioId: u.id, detalhes: { arquivo: arquivo?.nome ?? null, itens: r.rascunho?.itens.length ?? 0 } });
    return { ...r, lojaId: loja.id };
  });
}

// ─────────────── Código de barras ───────────────

/** Bipou um EAN: abre o produto se já existe; senão inicia o cadastro com o código (e nome/marca de bases abertas quando houver). */
export async function biparCodigoAcao(codigo: string) {
  const r = await executar(async () => {
    await exigirPermissao('produtos');
    const ean = z.string().transform((s) => s.replace(/\D/g, '')).pipe(z.string().regex(/^\d{8,14}$/, 'Código de barras inválido (8 a 14 dígitos).')).parse(codigo);
    const p = await db.produto.findFirst({ where: { ean }, select: { id: true } });
    if (p) return `/admin/produtos/${p.id}?bipado=1`;
    const x = new URLSearchParams({ ean });
    for (const base of ['world.openbeautyfacts.org', 'world.openfoodfacts.org']) {
      try {
        const res = await fetch(`https://${base}/api/v2/product/${ean}.json?fields=product_name,brands`, { signal: AbortSignal.timeout(3000), headers: { 'user-agent': 'PainelFarmacia/1.0' } });
        const j = (await res.json()) as { status?: number; product?: { product_name?: string; brands?: string } };
        if (j.status === 1 && j.product?.product_name) { x.set('nome', j.product.product_name.slice(0, 150)); if (j.product.brands) x.set('marca', j.product.brands.split(',')[0].trim().slice(0, 60)); break; }
      } catch { /* sem dados externos: segue só com o código */ }
    }
    return `/admin/produtos/novo?${x}`;
  });
  if (!r.ok) return r;
  redirect(r.dados!);
}

// ─────────────── WhatsApp da loja ───────────────

export async function responderWhatsAcao(alvo: { conversaId?: string; numero?: string }, texto: string) {
  return executar(async () => {
    const u = await exigirPermissao('atendimento');
    const { limitarTaxa } = await import('@/server/auth');
    await limitarTaxa(`whats:${u.id}`, 120, 60_000);
    const { responder } = await import('@/server/whatsapp/conversas');
    return responder(u.id, { conversaId: alvo.conversaId ? uuid.parse(alvo.conversaId) : undefined, numero: alvo.numero ? z.string().max(20).parse(alvo.numero) : undefined }, z.string().parse(texto));
  });
}

export async function conectarWhatsAcao() {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { conectar } = await import('@/server/whatsapp/evolution');
    const r = await conectar(u.id);
    await auditar('whatsapp.conectar', { usuarioId: u.id });
    return r;
  });
}

export async function desconectarWhatsAcao() {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { desconectar } = await import('@/server/whatsapp/evolution');
    await desconectar();
    await auditar('whatsapp.desconectar', { usuarioId: u.id });
    refresh();
  }, 'WhatsApp desconectado');
}

export async function rotacionarTokenWebhookAcao() {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { rotacionarTokenWebhook } = await import('@/server/whatsapp/evolution');
    const r = await rotacionarTokenWebhook(u.id);
    await auditar('integracao.token_webhook_rotacionado', { usuarioId: u.id, detalhes: r });
    refresh();
    if (!r.reapontado) throw new ErroNegocio('Token trocado, mas o servidor do WhatsApp não respondeu: clique em "Conectar" no WhatsApp para reapontar o webhook.');
  }, 'Token do webhook trocado e WhatsApp reapontado.');
}

export async function salvarEvolutionAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('configuracoes');
    const { salvarSegredo, obterSegredo, exigirHostPublico, INTEGRACOES } = await import('@/server/integracoes');
    const url = String(form.get('url') ?? '').trim().replace(/\/+$/, '');
    const chave = String(form.get('chave') ?? '').trim();
    if (!INTEGRACOES.EVOLUTION_URL.formato.test(url)) throw new ErroNegocio('Endereço inválido. Use https://seu-servidor.com');
    // Trocar o servidor sem informar a chave mandaria a chave salva para o servidor novo (V20)
    const anterior = await obterSegredo('EVOLUTION_URL');
    if (anterior && new URL(anterior).host !== new URL(url).host && !chave) throw new ErroNegocio('Ao trocar o servidor, informe também a chave da Evolution API desse servidor.');
    await exigirHostPublico(url);
    await salvarSegredo('EVOLUTION_URL', url, u.id);
    if (chave) {
      if (!INTEGRACOES.EVOLUTION_API_KEY.formato.test(chave)) throw new ErroNegocio('Chave inválida.');
      await salvarSegredo('EVOLUTION_API_KEY', chave, u.id);
    }
    refresh();
  }, 'Servidor do WhatsApp salvo');
}

// ─────────────── Financeiro ───────────────

const dataBR = (v: FormDataEntryValue | null) => { const s = String(v ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErroNegocio('Data inválida.'); return new Date(`${s}T12:00:00-03:00`); };
const uuidOpc = (v: FormDataEntryValue | null) => (v ? uuid.parse(String(v)) : null);

export async function salvarLancamentoAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('financeiro');
    const f = await import('@/server/financeiro');
    const c = campos(form);
    const tipo = z.enum(['RECEITA', 'DESPESA']).parse(c.tipo);
    const descricao = z.string().trim().min(2, 'Descreva o lançamento').max(150).parse(c.descricao);
    const modo = c.modo ?? 'unico';
    const n = Math.max(1, Math.min(60, Number(c.vezes) || 1));
    await f.criarLancamento({
      tipo, descricao, valor: centavos(form.get('valor')), vencimento: dataBR(form.get('vencimento')), competencia: c.competencia ? dataBR(form.get('competencia')) : undefined,
      categoriaId: uuid.parse(c.categoriaId), contaId: uuidOpc(form.get('contaId')), fornecedorId: uuidOpc(form.get('fornecedorId')), funcionarioId: uuidOpc(form.get('funcionarioId')),
      pessoa: c.pessoa || null, documento: c.documento || null, observacao: c.observacao || null, formaPagamento: c.formaPagamento || null,
      parcelas: modo === 'parcelado' ? n : 1, repetirMeses: modo === 'mensal' ? n : 1, jaPago: form.get('jaPago') === 'on',
    }, u.id);
    refresh();
  }, 'Lançamento salvo');
}

export async function baixarLancamentoAcao(id: string, _: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('financeiro');
    const { baixarLancamento } = await import('@/server/financeiro');
    await baixarLancamento(uuid.parse(id), { pagoEm: dataBR(form.get('pagoEm')), valorPago: centavos(form.get('valorPago')), contaId: uuidOpc(form.get('contaId')), formaPagamento: String(form.get('formaPagamento') || '') || null }, u.id);
    refresh();
  }, 'Baixa registrada');
}

export async function reabrirLancamentoAcao(id: string) {
  return executar(async () => { const u = await exigirPermissaoSensivel('financeiro'); const f = await import('@/server/financeiro'); await f.reabrirLancamento(uuid.parse(id), u.id); refresh(); }, 'Lançamento reaberto');
}

export async function cancelarLancamentoAcao(id: string) {
  return executar(async () => { const u = await exigirPermissaoSensivel('financeiro'); const f = await import('@/server/financeiro'); await f.cancelarLancamento(uuid.parse(id), u.id); refresh(); }, 'Lançamento cancelado');
}

export async function salvarContaFinanceiraAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('financeiro');
    const c = campos(form);
    const dados = { nome: z.string().trim().min(2).max(60).parse(c.nome), tipo: z.enum(['CAIXA', 'BANCO', 'CARTEIRA']).parse(c.tipo), saldoInicial: centavos(form.get('saldoInicial')), ativa: form.get('inativa') !== 'on' };
    const id = uuidOpc(form.get('id'));
    if (id) await db.contaFinanceira.update({ where: { id }, data: dados }); else await db.contaFinanceira.create({ data: dados });
    await auditar('financeiro.conta', { usuarioId: u.id, detalhes: { nome: dados.nome } });
    refresh();
  }, 'Conta salva');
}

export async function salvarCategoriaFinanceiraAcao(_: unknown, form: FormData) {
  return executar(async () => {
    await exigirPermissaoSensivel('financeiro');
    const { GRUPOS } = await import('@/server/financeiro');
    const c = campos(form);
    const dados = { nome: z.string().trim().min(2).max(60).parse(c.nome), tipo: z.enum(['RECEITA', 'DESPESA']).parse(c.tipo), grupo: z.string().refine((g) => g in GRUPOS).parse(c.grupo) };
    try { await db.categoriaFinanceira.create({ data: dados }); } catch { throw new ErroNegocio('Já existe uma categoria com esse nome.'); }
    refresh();
  }, 'Categoria criada');
}

export async function gerarFolhaAcao(_: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('financeiro');
    const { gerarFolha } = await import('@/server/financeiro');
    const n = await gerarFolha(String(form.get('mes') ?? ''), u.id);
    refresh();
    return n;
  }, 'Folha gerada em contas a pagar (funcionários que já tinham folha no mês foram ignorados)');
}

export async function gerarRepassesAcao(de: string, ate: string) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('financeiro');
    const { gerarRepasses } = await import('@/server/financeiro');
    const n = await gerarRepasses(new Date(`${de}T00:00:00-03:00`), new Date(new Date(`${ate}T00:00:00-03:00`).getTime() + 86_400_000), u.id);
    refresh();
    return n;
  }, 'Repasses dos motoboys lançados em contas a pagar');
}

// ─────────────── Funcionários ───────────────

export async function salvarFuncionarioAcao(_: unknown, form: FormData) {
  const p = z.object({
    nome: z.string().trim().min(3).max(120), cargo: z.string().trim().min(2).max(60), setor: z.string().max(60).optional(),
    tipoContrato: z.enum(['CLT', 'PJ', 'ESTAGIO', 'TEMPORARIO', 'AUTONOMO']), telefone: z.string().max(20).optional(), email: z.string().max(120).optional(),
    rg: z.string().max(20).optional(), endereco: z.string().max(200).optional(), jornada: z.string().max(60).optional(), escala: z.string().max(120).optional(),
    crf: z.string().max(30).optional(), observacoes: z.string().max(1000).optional(),
  }).safeParse(campos(form));
  if (!p.success) return errosZod(p.error);
  const r = await executar(async () => {
    const u = await exigirPermissaoSensivel('funcionarios');
    const { cifrar } = await import('@/server/cripto');
    const { cpfValido } = await import('@/lib/texto');
    const cpf = String(form.get('cpf') ?? '').replace(/\D/g, '');
    if (cpf && !cpfValido(cpf)) throw new ErroNegocio('CPF inválido.');
    const pix = String(form.get('pix') ?? '').trim();
    const d = p.data;
    const opc = (v?: string) => (v?.trim() ? v.trim() : null);
    const dados = {
      nome: d.nome, cargo: d.cargo, setor: opc(d.setor), tipoContrato: d.tipoContrato, telefone: opc(d.telefone), email: opc(d.email), rg: opc(d.rg), endereco: opc(d.endereco),
      jornada: opc(d.jornada), escala: opc(d.escala), crf: opc(d.crf), observacoes: opc(d.observacoes),
      admissao: dataBR(form.get('admissao')), nascimento: form.get('nascimento') ? dataBR(form.get('nascimento')) : null,
      salario: centavos(form.get('salario')), valeTransporte: centavos(form.get('valeTransporte')), valeRefeicao: centavos(form.get('valeRefeicao')), outrosBeneficios: centavos(form.get('outrosBeneficios')),
      usuarioId: uuidOpc(form.get('usuarioId')),
      ...(cpf ? { cpfCifrado: cifrar(cpf) } : {}), ...(pix ? { pixCifrado: cifrar(pix) } : {}),
    };
    const id = uuidOpc(form.get('id'));
    if (dados.usuarioId && u.papel !== 'ADMIN' && (await db.usuario.findUnique({ where: { id: dados.usuarioId }, select: { papel: true } }))?.papel === 'ADMIN') throw new ErroNegocio('Somente o Administrador vincula o próprio acesso a um funcionário.', 403);
    try {
      const f = id ? await db.funcionario.update({ where: { id }, data: dados }) : await db.funcionario.create({ data: dados });
      await auditar(id ? 'funcionario.editado' : 'funcionario.criado', { usuarioId: u.id, alvo: f.id });
      refresh();
      return id ? null : f.id;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ErroNegocio('Esse acesso ao sistema já está ligado a outro funcionário.');
      throw e;
    }
  }, 'Funcionário salvo');
  if (r.ok && r.dados) redirect(`/admin/funcionarios/${r.dados}`);
  return r;
}

export async function desligarFuncionarioAcao(id: string, data?: string) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('funcionarios');
    const quando = data && /^\d{4}-\d{2}-\d{2}$/.test(data) ? new Date(`${data}T12:00:00-03:00`) : new Date();
    const antes = await db.funcionario.findUniqueOrThrow({ where: { id: uuid.parse(id) }, select: { usuarioId: true } });
    const acesso = antes.usuarioId ? await db.usuario.findUnique({ where: { id: antes.usuarioId }, select: { papel: true } }) : null;
    if (acesso?.papel === 'ADMIN' && u.papel !== 'ADMIN') throw new ErroNegocio('Somente o Administrador desliga o acesso de um Administrador.', 403);
    const f = await db.funcionario.update({ where: { id: uuid.parse(id) }, data: { ativo: false, demissao: quando } });
    if (f.usuarioId) { await db.usuario.update({ where: { id: f.usuarioId }, data: { ativo: false } }); await db.sessao.deleteMany({ where: { usuarioId: f.usuarioId } }); }
    await auditar('funcionario.desligado', { usuarioId: u.id, alvo: id });
    refresh();
  }, 'Funcionário desligado. O acesso ao sistema também foi bloqueado.');
}

export async function reativarFuncionarioAcao(id: string) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('funcionarios');
    await db.funcionario.update({ where: { id: uuid.parse(id) }, data: { ativo: true, demissao: null } });
    await auditar('funcionario.reativado', { usuarioId: u.id, alvo: id });
    refresh();
  }, 'Funcionário reativado');
}

export async function salvarOcorrenciaAcao(funcionarioId: string, _: unknown, form: FormData) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('funcionarios');
    const { TIPOS_OCORRENCIA } = await import('@/server/funcionarios');
    const tipo = z.string().refine((t) => t in TIPOS_OCORRENCIA, 'Tipo inválido').parse(form.get('tipo'));
    const inicio = dataBR(form.get('inicio'));
    const fim = form.get('fim') ? dataBR(form.get('fim')) : null;
    if (fim && fim < inicio) throw new ErroNegocio('A data final é antes da inicial.');
    await db.ocorrenciaFuncionario.create({ data: { funcionarioId: uuid.parse(funcionarioId), tipo, inicio, fim, valor: TIPOS_OCORRENCIA[tipo].temValor ? centavos(form.get('valor')) || null : null, descricao: String(form.get('descricao') ?? '').slice(0, 500) || null, criadoPor: u.id } });
    await auditar('funcionario.ocorrencia', { usuarioId: u.id, alvo: funcionarioId, detalhes: { tipo } });
    refresh();
  }, 'Registro adicionado');
}

export async function excluirOcorrenciaAcao(id: string) {
  return executar(async () => {
    const u = await exigirPermissaoSensivel('funcionarios');
    await db.ocorrenciaFuncionario.delete({ where: { id: uuid.parse(id) } });
    await auditar('funcionario.ocorrencia_excluida', { usuarioId: u.id, alvo: id });
    refresh();
  });
}
