import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { cifrar, decifrar, indiceTelefone } from './cripto';

/**
 * Cifragem TRANSPARENTE de dados pessoais (LGPD) na camada de acesso ao banco.
 * Quem lê/grava pelo Prisma vê o valor normal; no banco (e em qualquer backup ou cópia) fica cifrado
 * com AES-256-GCM. Complementa os campos que já eram cifrados explicitamente (CPF, receitas, conversas).
 *
 *  texto → 'enc:'  + cifrar(valor)
 *  json  → 'encj:' + cifrar(JSON.stringify(valor))  (gravado como string JSON)
 *
 * Campos cifrados NÃO podem ser usados em filtros (where) nem ordenação: a extensão recusa, para que
 * ninguém escreva uma busca que silenciosamente nunca encontra nada. Telefone do cliente tem índice
 * próprio (Usuario.telefoneHash) para o WhatsApp localizar o cadastro.
 */
export const CAMPOS_CIFRADOS: Record<string, { texto?: readonly string[]; json?: readonly string[] }> = {
  Usuario: { texto: ['telefone'] },
  Endereco: { texto: ['destinatario', 'logradouro', 'numero', 'complemento'] },
  Pedido: { texto: ['cpfNaNota', 'observacao'], json: ['enderecoEntrega'] },
  Funcionario: { texto: ['rg', 'telefone', 'email', 'endereco', 'observacoes'] },
  OcorrenciaFuncionario: { texto: ['descricao'] },
  Lembrete: { texto: ['nomeMedicamento', 'dosagem'] },
  Conversa: { texto: ['titulo', 'motivoEncaminhamento'] },
  Receita: { texto: ['observacao'] },
  WhatsappConversa: { texto: ['ultimaPrevia'] },
};

/** Relações que permitem escrita aninhada em um modelo com campos cifrados. */
const RELACOES: Record<string, Record<string, string>> = {
  Usuario: { enderecos: 'Endereco', pedidos: 'Pedido', lembretes: 'Lembrete', conversas: 'Conversa', conversasAtendidas: 'Conversa', receitas: 'Receita', receitasAvaliadas: 'Receita' },
  Endereco: { usuario: 'Usuario' },
  Pedido: { usuario: 'Usuario', receitas: 'Receita' },
  Funcionario: { ocorrencias: 'OcorrenciaFuncionario' },
  OcorrenciaFuncionario: { funcionario: 'Funcionario' },
  Lembrete: { usuario: 'Usuario' },
  Conversa: { usuario: 'Usuario', farmaceutico: 'Usuario' },
  Receita: { pedido: 'Pedido', usuario: 'Usuario', farmaceutico: 'Usuario' },
  Sessao: { usuario: 'Usuario' },
  Carrinho: { usuario: 'Usuario' },
  Assinatura: { usuario: 'Usuario', endereco: 'Endereco' },
  Avaliacao: { usuario: 'Usuario' },
  Favorito: { usuario: 'Usuario' },
  MovimentoPontos: { usuario: 'Usuario' },
  TokenSenha: { usuario: 'Usuario' },
  CaixaSessao: { operador: 'Usuario', vendas: 'Pedido' },
  Loja: { equipe: 'Usuario', pedidos: 'Pedido' },
  PedidoItem: { pedido: 'Pedido' },
  PedidoEvento: { pedido: 'Pedido' },
  Pagamento: { pedido: 'Pedido' },
  NotaFiscal: { pedido: 'Pedido' },
  Escrituracao: { pedido: 'Pedido', receita: 'Receita' },
  Mensagem: { conversa: 'Conversa' },
  WhatsappMensagem: { conversa: 'WhatsappConversa' },
  Motoboy: { pedidos: 'Pedido' },
  Cupom: { pedidos: 'Pedido' },
  Lancamento: { funcionario: 'Funcionario' },
};

const P_TEXTO = 'enc:';
const P_JSON = 'encj:';

const fechar = (v: string) => (v.startsWith(P_TEXTO) || v.startsWith(P_JSON) ? v : P_TEXTO + cifrar(v));
const fecharJson = (v: unknown) => (typeof v === 'string' && v.startsWith(P_JSON) ? v : P_JSON + cifrar(JSON.stringify(v)));
const ehNuloPrisma = (v: unknown) => v === null || v === undefined || v === Prisma.DbNull || v === Prisma.JsonNull || v === Prisma.AnyNull;

type Obj = Record<string, unknown>;
const ehObjeto = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Cifra, no lugar, os campos de `dados` (um registro de create/update) do `modelo`, inclusive escritas aninhadas. */
export function cifrarDados(modelo: string, dados: unknown): void {
  if (Array.isArray(dados)) { for (const d of dados) cifrarDados(modelo, d); return; }
  if (!ehObjeto(dados)) return;
  const campos = CAMPOS_CIFRADOS[modelo];
  for (const chave of Object.keys(dados)) {
    const v = dados[chave];
    if (campos?.texto?.includes(chave)) {
      const bruto = ehObjeto(v) && 'set' in v ? v.set : v;
      if (modelo === 'Usuario' && chave === 'telefone') dados.telefoneHash = typeof bruto === 'string' && bruto.trim() ? indiceTelefone(bruto) : null;
      if (typeof bruto === 'string') {
        if (ehObjeto(v)) v.set = fechar(bruto); else dados[chave] = fechar(bruto);
      } else if (bruto !== null && bruto !== undefined) {
        throw new Error(`Campo cifrado ${modelo}.${chave} só aceita texto (recebeu ${typeof bruto}).`);
      }
    } else if (campos?.json?.includes(chave)) {
      if (!ehNuloPrisma(v)) dados[chave] = fecharJson(v);
    } else {
      const alvo = RELACOES[modelo]?.[chave];
      if (alvo && ehObjeto(v)) cifrarAninhado(alvo, v);
    }
  }
}

function cifrarAninhado(modelo: string, op: Obj) {
  const cadaUm = (x: unknown, fn: (o: Obj) => void) => (Array.isArray(x) ? x.forEach((i) => ehObjeto(i) && fn(i)) : ehObjeto(x) && fn(x));
  if ('create' in op) cifrarDados(modelo, op.create);
  if ('createMany' in op && ehObjeto(op.createMany)) cifrarDados(modelo, op.createMany.data);
  if ('connectOrCreate' in op) cadaUm(op.connectOrCreate, (o) => cifrarDados(modelo, o.create));
  if ('upsert' in op) cadaUm(op.upsert, (o) => { cifrarDados(modelo, o.create); cifrarDados(modelo, o.update); });
  for (const k of ['update', 'updateMany'] as const) {
    if (k in op) cadaUm(op[k], (o) => cifrarDados(modelo, 'data' in o && ('where' in o || Object.keys(o).length === 1) ? o.data : o));
  }
}

/** Recusa filtro/ordenação por campo cifrado (o banco só vê o texto cifrado; a busca nunca acharia nada). */
export function recusarFiltroCifrado(modelo: string, where: unknown, onde = 'where'): void {
  const campos = CAMPOS_CIFRADOS[modelo];
  if (!campos || !ehObjeto(where)) {
    if (Array.isArray(where)) where.forEach((w) => recusarFiltroCifrado(modelo, w, onde));
    return;
  }
  for (const [k, v] of Object.entries(where)) {
    if (k === 'AND' || k === 'OR' || k === 'NOT') recusarFiltroCifrado(modelo, v, onde);
    else if (campos.texto?.includes(k) || campos.json?.includes(k)) {
      throw new Error(`${modelo}.${k} é cifrado e não pode ser usado em ${onde}.${modelo === 'Usuario' && k === 'telefone' ? ' Use telefoneHash = indiceTelefone(numero).' : ''}`);
    }
  }
}

/** Decifra, no lugar, qualquer valor marcado como cifrado em um resultado (inclusive includes e SQL cru). */
export function abrirResultado<T>(v: T): T {
  if (typeof v === 'string') {
    if (v.startsWith(P_JSON)) return JSON.parse(decifrar(v.slice(P_JSON.length))!) as T;
    if (v.startsWith(P_TEXTO)) return decifrar(v.slice(P_TEXTO.length)) as T;
    return v;
  }
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = abrirResultado(v[i]); return v; }
  if (ehObjeto(v)) { for (const k of Object.keys(v)) (v as Obj)[k] = abrirResultado((v as Obj)[k]); }
  return v;
}

const ESCRITAS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

/** Aplica a cifragem transparente a um PrismaClient. */
export function comCifraDeCampos<C extends { $extends: (...a: never[]) => unknown }>(cliente: C) {
  return (cliente as unknown as { $extends: typeof Prisma.defineExtension }).$extends({
    name: 'cifra-campos',
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (model) {
          const a = args as Obj | undefined;
          if (a && CAMPOS_CIFRADOS[model]) {
            recusarFiltroCifrado(model, a.where);
            if (a.orderBy) recusarFiltroCifrado(model, a.orderBy, 'orderBy');
          }
          if (a && ESCRITAS.has(operation)) {
            if (operation === 'upsert') { cifrarDados(model, a.create); cifrarDados(model, a.update); }
            else cifrarDados(model, a.data);
          }
        }
        return abrirResultado(await query(args));
      },
    },
  }) as unknown as C;
}
