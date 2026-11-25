'use client';
import { useActionState, useState, useTransition } from 'react';
import { iniciarConfiguracao2fa, ativar2fa, desativar2fa, novosCodigosRecuperacaoAcao, encerrarSessaoAcao, encerrarOutrasSessoesAcao, confirmarIdentidadeAcao } from '@/app/acoes/seguranca';
import { Aviso, Botao, Campo } from '@/components/ui';

type Res = { ok: boolean; erro?: string; mensagem?: string } | null | undefined;
const Retorno = ({ estado }: { estado: Res }) => (!estado ? null : estado.ok ? (estado.mensagem ? <Aviso tipo="sucesso">{estado.mensagem}</Aviso> : null) : <Aviso tipo="erro">{estado.erro}</Aviso>);

function ListaCodigos({ codigos }: { codigos: string[] }) {
  const texto = `New Farma Popular — códigos de recuperação\nCada código funciona UMA vez. Guarde em lugar seguro.\n\n${codigos.join('\n')}\n`;
  return (
    <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-5">
      <p className="font-semibold text-amber-900">Guarde estes códigos agora — eles não serão mostrados de novo.</p>
      <p className="text-sm text-amber-900/80">Se perder o celular, cada código serve para entrar uma única vez no lugar do código do app.</p>
      <ol className="grid grid-cols-2 gap-2 font-mono text-sm sm:grid-cols-5">{codigos.map((c) => <li key={c} className="rounded-lg bg-white px-2 py-1 text-center">{c}</li>)}</ol>
      <div className="flex flex-wrap gap-2">
        <Botao type="button" variante="secundario" tamanho="sm" onClick={() => navigator.clipboard.writeText(texto)}>Copiar</Botao>
        <a className="inline-flex items-center rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold" download="newfarma-codigos-recuperacao.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(texto)}`}>Baixar .txt</a>
      </div>
    </div>
  );
}

/** Ativar (ou trocar de celular): QR Code → primeiro código → códigos de recuperação. */
export function Configurar2fa({ ativo }: { ativo: boolean }) {
  const [qr, setQr] = useState<{ svg: string; segredo: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [gerando, iniciar] = useTransition();
  const [estado, acao, pendente] = useActionState(ativar2fa, null);
  const codigos = estado?.ok ? estado.dados?.codigos : null;
  if (codigos) return <ListaCodigos codigos={codigos} />;
  if (!qr) {
    return (
      <div className="space-y-3">
        {erro && <Aviso tipo="erro">{erro}</Aviso>}
        <Botao variante={ativo ? 'secundario' : 'primario'} disabled={gerando} onClick={() => iniciar(async () => {
          const r = await iniciarConfiguracao2fa();
          if (r.ok) { setQr(r.dados!); setErro(null); } else setErro(r.erro);
        })}>{gerando ? 'Gerando…' : ativo ? 'Trocar de celular' : 'Ativar verificação em duas etapas'}</Botao>
      </div>
    );
  }
  return (
    <form action={acao} className="grid gap-6 md:grid-cols-[220px_1fr]">
      {/* SVG gerado no servidor pela biblioteca qrcode a partir do segredo (sem conteúdo do usuário) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3" dangerouslySetInnerHTML={{ __html: qr.svg }} />
      <div className="space-y-3 text-sm">
        <ol className="list-decimal space-y-1 pl-5 text-slate-700">
          <li>Instale um app autenticador (Google Authenticator, Microsoft Authenticator ou Authy).</li>
          <li>Toque em <b>+</b> e escaneie o QR Code. Sem câmera? Digite a chave: <code className="rounded bg-slate-100 px-1 font-mono">{qr.segredo}</code></li>
          <li>Digite abaixo os 6 números que aparecem em <b>New Farma Popular</b>.</li>
        </ol>
        <Campo rotulo="Código de 6 dígitos"><input name="codigo" inputMode="numeric" autoComplete="one-time-code" required maxLength={7} className="campo max-w-40 text-center text-xl tracking-[0.3em]" /></Campo>
        <Retorno estado={estado} />
        <Botao disabled={pendente}>{pendente ? 'Conferindo…' : 'Confirmar e ativar'}</Botao>
      </div>
    </form>
  );
}

export function Desativar2fa() {
  const [estado, acao, pendente] = useActionState(desativar2fa, null);
  return (
    <form action={acao} className="flex flex-wrap items-end gap-2">
      <Campo rotulo="Código atual para desativar"><input name="codigo" inputMode="numeric" required className="campo max-w-40" /></Campo>
      <Botao variante="perigo" disabled={pendente}>Desativar</Botao>
      <div className="w-full"><Retorno estado={estado} /></div>
    </form>
  );
}

export function RegerarCodigos({ restantes }: { restantes: number }) {
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [p, iniciar] = useTransition();
  if (codigos) return <ListaCodigos codigos={codigos} />;
  return (
    <div className="space-y-2">
      <p className="text-sm text-slate-600">Códigos de recuperação disponíveis: <b>{restantes}</b> de 10.</p>
      {erro && <Aviso tipo="erro">{erro}</Aviso>}
      <Botao variante="secundario" tamanho="sm" disabled={p} onClick={() => iniciar(async () => {
        const r = await novosCodigosRecuperacaoAcao();
        if (r.ok) setCodigos(r.dados!.codigos); else setErro(r.erro);
      })}>Gerar novos códigos</Botao>
    </div>
  );
}

export function EncerrarSessao({ id }: { id: string }) {
  const [p, iniciar] = useTransition();
  return <button disabled={p} onClick={() => iniciar(async () => { await encerrarSessaoAcao(id); })} className="text-sm font-semibold text-rose-700 hover:underline disabled:opacity-50">Encerrar</button>;
}

export function EncerrarOutras() {
  const [p, iniciar] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      <Botao variante="perigo" tamanho="sm" disabled={p} onClick={() => iniciar(async () => { const r = await encerrarOutrasSessoesAcao(); setMsg(r.ok ? r.mensagem ?? null : r.erro); })}>Sair de todos os outros dispositivos</Botao>
      {msg && <span className="text-sm text-slate-600">{msg}</span>}
    </div>
  );
}

/** Confirmação de identidade (modo protegido). `comTotp` define se pede código ou senha. */
export function ConfirmarIdentidade({ comTotp, aoConfirmar }: { comTotp: boolean; aoConfirmar?: () => void }) {
  const [estado, acao, pendente] = useActionState(async (a: unknown, f: FormData) => {
    const r = await confirmarIdentidadeAcao(a, f);
    if (r.ok) aoConfirmar?.();
    return r;
  }, null);
  return (
    <form action={acao} className="space-y-3">
      <Campo rotulo={comTotp ? 'Código do app autenticador' : 'Sua senha'}>
        <input name="codigo" type={comTotp ? 'text' : 'password'} inputMode={comTotp ? 'numeric' : undefined} autoComplete={comTotp ? 'one-time-code' : 'current-password'} autoFocus required className="campo" />
      </Campo>
      <Retorno estado={estado} />
      <Botao bloco disabled={pendente}>{pendente ? 'Conferindo…' : 'Liberar por 15 minutos'}</Botao>
    </form>
  );
}
