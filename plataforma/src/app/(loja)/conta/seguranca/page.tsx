import { Suspense } from 'react';
import { connection } from 'next/server';
import { db } from '@/server/db';
import { exigirLogin, sessaoAtual, ehEquipe, exige2faEquipe, SESSAO_EQUIPE } from '@/server/auth';
import { Aviso, Badge, Esqueleto, TituloPagina } from '@/components/ui';
import { Configurar2fa, Desativar2fa, RegerarCodigos, EncerrarSessao, EncerrarOutras } from '@/components/conta/Seguranca';

export const metadata = { title: 'Segurança da conta' };

/** Nome amigável do navegador/sistema a partir do user-agent (só para exibição). */
function dispositivo(ua: string | null) {
  if (!ua) return 'Dispositivo desconhecido';
  const nav = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  const so = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return so ? `${nav} no ${so}` : nav;
}
const quando = (d: Date) => d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

async function Conteudo({ searchParams }: { searchParams: PageProps<'/conta/seguranca'>['searchParams'] }) {
  await connection();
  const sp = await searchParams;
  const u = await exigirLogin('/conta/seguranca');
  const [atual, c, sessoes] = await Promise.all([
    sessaoAtual(),
    db.usuario.findUniqueOrThrow({ where: { id: u.id }, select: { totpAtivoEm: true, codigosRecuperacao: true, papel: true } }),
    db.sessao.findMany({ where: { usuarioId: u.id, mfaPendente: false, expiraEm: { gt: new Date() } }, orderBy: { ultimoUsoEm: 'desc' }, take: 50 }),
  ]);
  const equipe = ehEquipe(c.papel);
  const obrigatorio = equipe && exige2faEquipe();
  return (
    <div className="space-y-6">
      {sp.exigido && !c.totpAtivoEm && <Aviso tipo="alerta">Para acessar o painel da farmácia, ative a verificação em duas etapas. Leva menos de um minuto.</Aviso>}
      {typeof sp.recuperacao === 'string' && <Aviso tipo={Number(sp.recuperacao) <= 3 ? 'alerta' : 'info'}>Você entrou com um código de recuperação. Restam {sp.recuperacao}. {Number(sp.recuperacao) <= 3 && 'Gere novos códigos abaixo.'}</Aviso>}

      <section className="cartao space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Verificação em duas etapas</h2>
          {c.totpAtivoEm ? <Badge cor="emerald">Ativa desde {c.totpAtivoEm.toLocaleDateString('pt-BR')}</Badge> : <Badge cor={obrigatorio ? 'rose' : 'slate'}>{obrigatorio ? 'Obrigatória — desativada' : 'Desativada'}</Badge>}
        </div>
        <p className="text-sm text-slate-600">Além da senha, o login pede um código que muda a cada 30 segundos no seu celular. Mesmo que alguém descubra sua senha, não consegue entrar.{equipe && ' Para a equipe também libera as ações sensíveis do painel.'}</p>
        <Configurar2fa ativo={!!c.totpAtivoEm} />
        {c.totpAtivoEm && <RegerarCodigos restantes={c.codigosRecuperacao.length} />}
        {c.totpAtivoEm && !obrigatorio && <Desativar2fa />}
      </section>

      <section className="cartao space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Onde sua conta está conectada</h2>
          {sessoes.length > 1 && <EncerrarOutras />}
        </div>
        {equipe && <p className="text-sm text-slate-500">Na equipe, a sessão termina após {SESSAO_EQUIPE.inatividadeMs / 3_600_000} h sem uso ou {SESSAO_EQUIPE.maximaMs / 3_600_000} h no total.</p>}
        <ul className="divide-y divide-slate-100">
          {sessoes.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
              <div>
                <p className="font-medium">{dispositivo(s.userAgent)} {s.id === atual?.id && <Badge cor="marca">Este dispositivo</Badge>}</p>
                <p className="text-slate-500">IP {s.ip ?? '—'} · entrou em {quando(s.criadoEm)} · último uso {quando(s.ultimoUsoEm)}</p>
              </div>
              {s.id !== atual?.id && <EncerrarSessao id={s.id} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default function Seguranca(props: PageProps<'/conta/seguranca'>) {
  return <><TituloPagina titulo="Segurança" subtitulo="Verificação em duas etapas e dispositivos conectados" /><Suspense fallback={<Esqueleto className="h-96" />}><Conteudo searchParams={props.searchParams} /></Suspense></>;
}
