import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { db } from '@/server/db';
import { CAMPOS_CIFRADOS } from '@/server/cifra-campos';
import { registrarMensagem } from '@/server/whatsapp/conversas';
import { usuario } from './ajuda';

const CLIENTE = 'cliente@farmacia.local';

/** Valor como está gravado no banco (sem passar pela extensão). */
async function bruto(tabela: string, coluna: string, id: string) {
  const r = await db.$queryRawUnsafe<{ v: unknown }[]>(`SELECT "${coluna}"::text AS v FROM "${tabela}" WHERE id = $1`, id);
  // $queryRawUnsafe também passa pela extensão; o cast ::text com prefixo evita a decifragem
  return r[0]?.v;
}
async function cru(tabela: string, coluna: string, id: string) {
  const r = await db.$queryRawUnsafe<{ v: string | null }[]>(`SELECT 'cru:' || "${coluna}"::text AS v FROM "${tabela}" WHERE id = $1`, id);
  return r[0]?.v?.slice(4) ?? null;
}

describe('cifragem transparente de dados pessoais (LGPD)', () => {
  it('grava cifrado e devolve legível — inclusive em escrita aninhada', async () => {
    const email = `cifra-${crypto.randomUUID()}@teste.local`;
    const u = await db.usuario.create({
      data: {
        nome: 'Teste Cifra', email, senhaHash: 'x', telefone: '98 99876-5432',
        enderecos: { create: { apelido: 'Casa', destinatario: 'Fulana de Tal', cep: '65071000', logradouro: 'Rua das Flores', numero: '123', complemento: 'Apto 4', bairro: 'Sol e Mar', cidade: 'São Luís', uf: 'MA' } },
      },
      include: { enderecos: true },
    });
    expect(u.telefone).toBe('98 99876-5432');
    expect(u.enderecos[0].logradouro).toBe('Rua das Flores');
    expect(await cru('Usuario', 'telefone', u.id)).toMatch(/^enc:v2\./);
    expect(await cru('Usuario', 'telefone', u.id)).not.toContain('99876');
    expect(await cru('Endereco', 'logradouro', u.enderecos[0].id)).toMatch(/^enc:v2\./);
    expect(await cru('Endereco', 'destinatario', u.enderecos[0].id)).not.toContain('Fulana');
    // SQL cru também volta decifrado
    expect(await bruto('Usuario', 'telefone', u.id)).toBe('98 99876-5432');

    // update com { set } e update aninhado
    await db.usuario.update({ where: { id: u.id }, data: { telefone: { set: '98 91111-2222' }, enderecos: { updateMany: { where: { usuarioId: u.id }, data: { numero: '999' } } } } });
    const de = await db.usuario.findUniqueOrThrow({ where: { id: u.id }, include: { enderecos: true } });
    expect(de.telefone).toBe('98 91111-2222');
    expect(de.enderecos[0].numero).toBe('999');
    expect(await cru('Endereco', 'numero', de.enderecos[0].id)).toMatch(/^enc:/);
  });

  it('JSON cifrado (endereço do pedido) mantém a estrutura', async () => {
    const alvo = await db.pedido.findFirstOrThrow({ select: { id: true } });
    const end = { logradouro: 'Av. Sol Nascente', numero: '15', bairro: 'Sol e Mar', cidade: 'São Luís', uf: 'MA', cep: '65068212' };
    const atualizado = await db.pedido.update({ where: { id: alvo.id }, data: { enderecoEntrega: end, cpfNaNota: '529.982.247-25' } });
    expect(atualizado.enderecoEntrega).toEqual(end);
    expect(atualizado.cpfNaNota).toBe('529.982.247-25');
    expect(await cru('Pedido', 'enderecoEntrega', alvo.id)).toMatch(/^"encj:v2\./);
    expect(await cru('Pedido', 'cpfNaNota', alvo.id)).not.toContain('529');
  });

  it('recusa filtrar por campo cifrado (a busca nunca acharia nada)', async () => {
    await expect(db.usuario.findFirst({ where: { telefone: '98999990000' } })).rejects.toThrow(/cifrado.*telefoneHash/);
    await expect(db.endereco.findMany({ where: { OR: [{ logradouro: { contains: 'Rua' } }] } })).rejects.toThrow(/cifrado/);
    await expect(db.lembrete.findMany({ orderBy: { nomeMedicamento: 'asc' } })).rejects.toThrow(/orderBy/);
  });

  it('WhatsApp localiza o cliente pelo índice do telefone e guarda a prévia cifrada', async () => {
    const c = await usuario(CLIENTE);
    await db.usuario.update({ where: { id: c.id }, data: { telefone: '(98) 99123-4567' } });
    await registrarMensagem({ externoId: `t-${crypto.randomUUID()}`, numero: '5598991234567', nome: 'Maria', deMim: false, tipo: 'texto', texto: 'Tem dipirona?', quando: new Date() });
    const conv = await db.whatsappConversa.findUniqueOrThrow({ where: { telefone: '5598991234567' } });
    expect(conv.usuarioId).toBe(c.id);
    expect(conv.ultimaPrevia).toBe('Tem dipirona?');
    expect(await cru('WhatsappConversa', 'ultimaPrevia', conv.id)).not.toContain('dipirona');
  });

  it('varredura: nenhum campo protegido ficou em claro no banco', async () => {
    const tabela = (m: string) => m; // nomes de modelo = nomes de tabela neste schema
    for (const [modelo, campos] of Object.entries(CAMPOS_CIFRADOS)) {
      for (const col of campos.texto ?? []) {
        const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${tabela(modelo)}" WHERE "${col}" IS NOT NULL AND "${col}" NOT LIKE 'enc:%'`);
        expect(Number(n), `${modelo}.${col} em claro`).toBe(0);
      }
      for (const col of campos.json ?? []) {
        const [{ n }] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${tabela(modelo)}" WHERE "${col}" IS NOT NULL AND "${col}" <> 'null'::jsonb AND NOT ("${col}"::text LIKE '"encj:%')`);
        expect(Number(n), `${modelo}.${col} em claro`).toBe(0);
      }
    }
  });
});

describe('rotação da chave-mestra', () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; vi.resetModules(); });

  it('a chave nova cifra; a antiga, mantida no chaveiro, ainda abre o que já estava gravado', async () => {
    const atual = await import('@/server/cripto');
    const antigo = atual.cifrar('dado gravado antes da rotação');
    const bytesAntigos = atual.cifrarBytes(Buffer.from('receita antiga'));

    const nova = crypto.randomBytes(32).toString('base64');
    process.env.APP_MASTER_KEYS_ANTIGAS = process.env.APP_MASTER_KEY;
    process.env.APP_MASTER_KEY = nova;
    vi.resetModules();
    const rotacionado = await import('@/server/cripto');
    expect(rotacionado.decifrar(antigo)).toBe('dado gravado antes da rotação');
    expect(rotacionado.decifrarBytes(bytesAntigos).toString()).toBe('receita antiga');
    const novo = rotacionado.cifrar('dado novo');
    expect(rotacionado.idChaveDe(novo)).not.toBe(rotacionado.idChaveDe(antigo));
    expect(rotacionado.bytesComChaveAtual(bytesAntigos)).toBe(false);

    delete process.env.APP_MASTER_KEYS_ANTIGAS;
    vi.resetModules();
    const semAntiga = await import('@/server/cripto');
    expect(() => semAntiga.decifrar(antigo)).toThrow(/não está no chaveiro/);
    expect(semAntiga.decifrar(novo)).toBe('dado novo');
  });

  it('formato legado v1 continua legível', async () => {
    const { config } = await import('@/server/config');
    const { decifrar } = await import('@/server/cripto');
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', config.chaves.dados, iv);
    const dados = Buffer.concat([c.update('legado', 'utf8'), c.final()]);
    const v1 = ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), dados.toString('base64url')].join('.');
    expect(decifrar(v1)).toBe('legado');
  });
});
