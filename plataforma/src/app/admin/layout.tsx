import Link from 'next/link';
import { Suspense } from 'react';
import { after, connection } from 'next/server';
import { db } from '@/server/db';
import { paginaAdmin, sessaoAtual, JANELA_REAUTENTICACAO_MS } from '@/server/auth';
import { ModoProtegido } from '@/components/admin/ModoProtegido';
import { GavetaAdmin } from '@/components/admin/GavetaAdmin';
import { MenuAdmin, type ItemMenu } from '@/components/admin/MenuAdmin';
import { sairAcao } from '@/app/acoes/conta';
import { pode, PAPEL, type Permissao } from '@/lib/dominio';
import { matrizPermissoes } from '@/server/permissoes';
import { FARMACIA } from '@/lib/farmacia';
import { rotinasSeVencidas } from '@/server/rotinas';

export const metadata = { title: { default: 'Painel', template: '%s · Painel' }, robots: { index: false } };

const ITENS: (Omit<ItemMenu, 'contador'> & { perm: Permissao })[] = [
  { href: '/admin', icone: 'painel', rotulo: 'Visão geral', grupo: 'Operação', perm: 'painel' },
  { href: '/admin/pedidos', icone: 'pedidos', rotulo: 'Pedidos', grupo: 'Operação', perm: 'pedidos' },
  { href: '/admin/entregas', icone: 'entregas', rotulo: 'Entregas', grupo: 'Operação', perm: 'entregas' },
  { href: '/admin/receitas', icone: 'receitas', rotulo: 'Receitas', grupo: 'Operação', perm: 'verReceitas' },
  { href: '/admin/whatsapp', icone: 'whatsapp', rotulo: 'WhatsApp', grupo: 'Operação', perm: 'atendimento' },
  { href: '/admin/pdv', icone: 'pdv', rotulo: 'PDV / Caixa', grupo: 'Operação', perm: 'pdv' },
  { href: '/admin/orcamentos', icone: 'orcamentos', rotulo: 'Orçamentos e pré-vendas', grupo: 'Operação', perm: 'orcamentos' },
  { href: '/admin/estoque', icone: 'estoque', rotulo: 'Estoque', grupo: 'Operação', perm: 'estoque' },
  { href: '/admin/inventario', icone: 'inventario', rotulo: 'Inventário (balanço)', grupo: 'Operação', perm: 'inventario' },
  { href: '/admin/produtos', icone: 'produtos', rotulo: 'Produtos e preços', grupo: 'Catálogo', perm: 'produtos' },
  { href: '/admin/marketing', icone: 'marketing', rotulo: 'Promoções e cupons', grupo: 'Catálogo', perm: 'marketing' },
  { href: '/admin/avaliacoes', icone: 'avaliacoes', rotulo: 'Avaliações', grupo: 'Catálogo', perm: 'avaliacoes' },
  { href: '/admin/entrada-nota', icone: 'notas', rotulo: 'Entrada de nota (XML)', grupo: 'Suprimentos', perm: 'notasEntrada' },
  { href: '/admin/compras', icone: 'compras', rotulo: 'Compras', grupo: 'Suprimentos', perm: 'compras' },
  { href: '/admin/cotacoes', icone: 'cotacoes', rotulo: 'Cotações', grupo: 'Suprimentos', perm: 'compras' },
  { href: '/admin/fornecedores', icone: 'fornecedores', rotulo: 'Fornecedores', grupo: 'Suprimentos', perm: 'compras' },
  { href: '/admin/clientes', icone: 'clientes', rotulo: 'Clientes', grupo: 'Gestão', perm: 'clientes' },
  { href: '/admin/crediario', icone: 'crediario', rotulo: 'Crediário', grupo: 'Gestão', perm: 'crediario' },
  { href: '/admin/convenios', icone: 'convenios', rotulo: 'Convênios', grupo: 'Gestão', perm: 'convenios' },
  { href: '/admin/financeiro', icone: 'financeiro', rotulo: 'Financeiro', grupo: 'Gestão', perm: 'financeiro' },
  { href: '/admin/comissoes', icone: 'comissoes', rotulo: 'Comissões', grupo: 'Gestão', perm: 'comissoes' },
  { href: '/admin/funcionarios', icone: 'funcionarios', rotulo: 'Funcionários', grupo: 'Gestão', perm: 'funcionarios' },
  { href: '/admin/notas', icone: 'notas', rotulo: 'Notas fiscais', grupo: 'Gestão', perm: 'notas' },
  { href: '/admin/relatorios', icone: 'relatorios', rotulo: 'Relatórios', grupo: 'Gestão', perm: 'relatorios' },
  { href: '/admin/anvisa', icone: 'anvisa', rotulo: 'ANVISA / SNGPC', grupo: 'Gestão', perm: 'anvisa' },
  { href: '/admin/equipe', icone: 'equipe', rotulo: 'Equipe', grupo: 'Administração', perm: 'equipe' },
  { href: '/admin/configuracoes', icone: 'configuracoes', rotulo: 'Configurações', grupo: 'Administração', perm: 'configuracoes' },
  { href: '/admin/permissoes', icone: 'permissoes', rotulo: 'Cargos e permissões', grupo: 'Administração', perm: 'configuracoes' },
  { href: '/admin/lojas', icone: 'lojas', rotulo: 'Loja', grupo: 'Administração', perm: 'lojas' },
  { href: '/admin/integracoes', icone: 'integracoes', rotulo: 'Integrações', grupo: 'Administração', perm: 'lojas' },
  { href: '/admin/auditoria', icone: 'auditoria', rotulo: 'Auditoria', grupo: 'Administração', perm: 'auditoria' },
  { href: '/admin/backup', icone: 'backup', rotulo: 'Backup', grupo: 'Administração', perm: 'backup' },
  { href: '/conta/seguranca', icone: 'seguranca', rotulo: 'Minha segurança (2FA)', grupo: 'Administração', perm: 'painel' },
];

async function Protecao() {
  await connection();
  const s = await sessaoAtual();
  if (!s) return null;
  const ate = s.reautenticadoEm ? s.reautenticadoEm.getTime() + JANELA_REAUTENTICACAO_MS : null;
  return <ModoProtegido liberadoAte={ate} comTotp={!!s.usuario.totpAtivoEm} />;
}

async function Lateral() {
  await connection();
  const u = await paginaAdmin('painel');
  // Na Vercel não há processo contínuo: o painel dá carona às rotinas (PIX vencido devolve o estoque)
  after(rotinasSeVencidas);
  const [receitas, pagos, avaliacoes, loja, atendimento] = await Promise.all([
    db.receita.count({ where: { status: 'PENDENTE' } }),
    db.pedido.count({ where: { status: 'PAGO', ...(u.lojaId && u.papel !== 'ADMIN' ? { lojaId: u.lojaId } : {}) } }),
    db.avaliacao.count({ where: { status: 'PENDENTE' } }),
    u.lojaId ? db.loja.findUnique({ where: { id: u.lojaId }, select: { nome: true } }) : null,
    db.whatsappConversa.aggregate({ _sum: { naoLidas: true } }).then((r) => r._sum.naoLidas ?? 0),
  ]);
  const contadores: Record<string, number> = { '/admin/whatsapp': atendimento, '/admin/receitas': receitas, '/admin/pedidos': pagos, '/admin/avaliacoes': avaliacoes };
  const matriz = await matrizPermissoes();
  const itens = ITENS.filter((i) => pode(u.papel, i.perm, matriz)).map(({ perm: _p, ...i }) => ({ ...i, contador: contadores[i.href] }));
  return (
    <>
      <MenuAdmin itens={itens} />
      <div className="mt-6 border-t border-white/10 pt-4 text-sm">
        <p className="font-semibold text-white">{u.nome}</p>
        <p className="text-xs text-slate-400">{PAPEL[u.papel]}{u.crf ? ` · ${u.crf}` : ''}{loja ? ` · ${loja.nome}` : ''}</p>
        <form action={sairAcao}><button className="mt-2 text-xs text-slate-400 underline hover:text-white">Sair</button></form>
      </div>
    </>
  );
}

export default function LayoutAdmin({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 overflow-y-auto bg-slate-900 px-3 py-5 lg:block">
        <Link href="/admin" className="mb-6 flex items-center gap-2 px-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-marca-500 text-lg font-black text-white">+</span>
          <span className="leading-tight"><span className="block text-sm font-bold text-white">{FARMACIA.nome}</span><span className="block text-xs text-slate-400">Painel de gestão</span></span>
        </Link>
        <Suspense fallback={<div className="space-y-2 px-3">{Array.from({ length: 10 }, (_, i) => <div key={i} className="h-7 animate-pulse rounded bg-white/5" />)}</div>}><Lateral /></Suspense>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur sm:px-8">
          <Suspense fallback={<span className="h-9 w-9 lg:hidden" />}><GavetaAdmin><Suspense><Lateral /></Suspense></GavetaAdmin></Suspense>
          <span className="hidden text-sm text-slate-500 sm:inline">Painel administrativo</span>
          <div className="flex items-center gap-3">
            <Suspense><Protecao /></Suspense>
            <Link href="/conta/seguranca" className="hidden text-sm text-slate-600 hover:underline md:inline">Minha segurança</Link>
            <Link href="/" className="text-sm font-semibold text-marca-700 hover:underline">Ver loja ↗</Link>
          </div>
        </header>
        <main className="p-4 sm:p-8">{children}</main>
      </div>
    </div>
  );
}
