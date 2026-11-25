// Recifragem: (1) cifra dados pessoais antigos que estavam em claro; (2) depois de uma rotação de
// APP_MASTER_KEY, regrava tudo com a chave atual e refaz os índices (CPF, telefone).
//
// Uso:  npx tsx --conditions=react-server scripts/recifrar.ts --simular   (só conta, não grava)
//       npx tsx --conditions=react-server scripts/recifrar.ts             (grava, em lotes de 200)
// Idempotente: pode rodar quantas vezes quiser. Detalhes: docs/ROTACAO-DE-CHAVES.md
import 'dotenv/config';
import { novoPrisma } from '../src/server/conexao-banco';
import { CAMPOS_CIFRADOS } from '../src/server/cifra-campos';
import { cifrar, decifrar, idChaveDe, cifrarBytes, decifrarBytes, bytesComChaveAtual, indiceCpf, indiceTelefone } from '../src/server/cripto';
import { chaveiro } from '../src/server/config';

const simular = process.argv.includes('--simular');
const { cliente: db } = novoPrisma(process.env.DATABASE_URL!, { nomeApp: 'newfarma-recifrar', max: 2 });
const LOTE = 200;
const atual = chaveiro.atual.id;

/** Colunas cifradas EXPLICITAMENTE pelo código (formato v1/v2 puro, sem prefixo enc:). */
const EXPLICITAS: Record<string, { pk: string; texto?: string[]; bytes?: string[] }> = {
  Usuario: { pk: 'id', texto: ['cpfCifrado'] },
  Funcionario: { pk: 'id', texto: ['cpfCifrado', 'pixCifrado'] },
  Receita: { pk: 'id', texto: ['prescritorCifrado'], bytes: ['arquivoCifrado'] },
  Mensagem: { pk: 'id', texto: ['textoCifrado', 'dadosCifrados'] },
  WhatsappMensagem: { pk: 'id', texto: ['textoCifrado'], bytes: ['midia'] },
  Integracao: { pk: 'chave', texto: ['valorCifrado'] },
};

const total = { lidos: 0, alterados: 0, campos: 0 };
const precisaTransparente = (v: string, json: boolean) => {
  const p = json ? 'encj:' : 'enc:';
  if (!v.startsWith(p)) return true; // em claro
  return idChaveDe(v.slice(p.length)) !== atual;
};
const novoTransparente = (v: string, json: boolean) => {
  const p = json ? 'encj:' : 'enc:';
  if (v.startsWith(p)) v = decifrar(v.slice(p.length))!;
  else if (json) v = JSON.stringify(JSON.parse(v)); // valor JSON em claro
  return p + cifrar(v);
};

async function processar(tabela: string, pk: string, colunas: { nome: string; tipo: 'enc' | 'encj' | 'v' | 'bytes' }[]) {
  let depois = '';
  for (;;) {
    const sel = colunas.map((c) => (c.tipo === 'encj' ? `"${c.nome}"::text AS "${c.nome}"` : `"${c.nome}"`)).join(', ');
    const extra = tabela === 'Usuario' ? ', "telefoneHash", "cpfHash"' : '';
    const linhas = await db.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT "${pk}" AS pk, ${sel}${extra} FROM "${tabela}" WHERE "${pk}" > $1 ORDER BY "${pk}" LIMIT ${LOTE}`, depois);
    if (!linhas.length) break;
    for (const l of linhas) {
      total.lidos++;
      const sets: string[] = [];
      const valores: unknown[] = [];
      const por = (col: string, v: unknown, cast = '') => { valores.push(v); sets.push(`"${col}" = $${valores.length}${cast}`); };
      for (const c of colunas) {
        const v = l[c.nome];
        if (v === null || v === undefined) continue;
        if (c.tipo === 'enc' && typeof v === 'string' && precisaTransparente(v, false)) por(c.nome, novoTransparente(v, false));
        if (c.tipo === 'encj' && typeof v === 'string' && v !== 'null') {
          const s = JSON.parse(v); // o valor JSON gravado (string "encj:..." ou objeto em claro)
          if (typeof s !== 'string' || precisaTransparente(s, true)) por(c.nome, JSON.stringify(novoTransparente(typeof s === 'string' ? s : JSON.stringify(s), true)), '::jsonb');
        }
        if (c.tipo === 'v' && typeof v === 'string' && idChaveDe(v) !== atual) por(c.nome, cifrar(decifrar(v)!));
        if (c.tipo === 'bytes' && v instanceof Uint8Array && !bytesComChaveAtual(v)) por(c.nome, cifrarBytes(decifrarBytes(v)));
      }
      if (tabela === 'Usuario') {
        const tel = typeof l.telefone === 'string' ? (l.telefone.startsWith('enc:') ? decifrar(l.telefone.slice(4)) : l.telefone) : null;
        const th = tel ? indiceTelefone(tel) : null;
        if (th !== l.telefoneHash) por('telefoneHash', th);
        const cpf = typeof l.cpfCifrado === 'string' ? decifrar(l.cpfCifrado) : null;
        const ch = cpf ? indiceCpf(cpf) : null;
        if (cpf && ch !== l.cpfHash) por('cpfHash', ch);
      }
      if (sets.length) {
        total.alterados++;
        total.campos += sets.length;
        if (!simular) {
          valores.push(l.pk);
          await db.$executeRawUnsafe(`UPDATE "${tabela}" SET ${sets.join(', ')} WHERE "${pk}" = $${valores.length}`, ...valores);
        }
      }
    }
    depois = String(linhas[linhas.length - 1].pk);
  }
}

async function main() {
const tabelas = new Set([...Object.keys(CAMPOS_CIFRADOS), ...Object.keys(EXPLICITAS)]);
console.log(`${simular ? '[SIMULAÇÃO] ' : ''}Recifrando com a chave ${atual} (${chaveiro.todas.length - 1} antiga(s) no chaveiro)`);
for (const t of tabelas) {
  const transp = CAMPOS_CIFRADOS[t] ?? {};
  const expl = EXPLICITAS[t];
  const colunas = [
    ...(transp.texto ?? []).map((nome) => ({ nome, tipo: 'enc' as const })),
    ...(transp.json ?? []).map((nome) => ({ nome, tipo: 'encj' as const })),
    ...(expl?.texto ?? []).map((nome) => ({ nome, tipo: 'v' as const })),
    ...(expl?.bytes ?? []).map((nome) => ({ nome, tipo: 'bytes' as const })),
  ];
  const antes = total.alterados;
  await processar(t, expl?.pk ?? 'id', colunas);
  console.log(`  ${t.padEnd(22)} ${total.alterados - antes} registro(s) ${simular ? 'a regravar' : 'regravado(s)'}`);
}
console.log(`Pronto: ${total.lidos} lidos, ${total.alterados} registros e ${total.campos} campos ${simular ? 'pendentes' : 'atualizados'}.`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
