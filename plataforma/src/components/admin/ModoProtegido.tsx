'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmarIdentidade } from '@/components/conta/Seguranca';
import { Icone } from '@/components/icones';
import { cx } from '@/components/ui';

/**
 * Modo protegido: ações sensíveis (financeiro, preços, cancelamentos, permissões, integrações…) só
 * funcionam por 15 minutos depois de confirmar o código do autenticador.
 */
export function ModoProtegido({ liberadoAte, comTotp }: { liberadoAte: number | null; comTotp: boolean }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setAgora(Date.now()), 15_000); return () => clearInterval(t); }, []);
  const restante = liberadoAte ? Math.max(0, liberadoAte - agora) : 0;
  const liberado = restante > 0;
  return (
    <>
      <button
        onClick={() => setAberto(true)}
        className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset', liberado ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-amber-50 text-amber-900 ring-amber-200 hover:bg-amber-100')}
        title="Ações sensíveis exigem confirmar sua identidade"
      >
        <Icone nome="cadeado" className="h-3.5 w-3.5" />
        {liberado ? `Ações sensíveis liberadas · ${Math.ceil(restante / 60_000)} min` : 'Liberar ações sensíveis'}
      </button>
      {aberto && (
        <div role="dialog" aria-modal="true" aria-labelledby="titulo-modo-protegido" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setAberto(false)}>
          <div className="cartao w-full max-w-sm space-y-3 p-6" onClick={(e) => e.stopPropagation()}>
            <h2 id="titulo-modo-protegido" className="text-lg font-bold">Confirmar identidade</h2>
            <p className="text-sm text-slate-600">Financeiro, preços, ajustes de estoque, cancelamentos, notas, permissões e integrações ficam liberados por 15 minutos.</p>
            <ConfirmarIdentidade comTotp={comTotp} aoConfirmar={() => { setAberto(false); router.refresh(); }} />
          </div>
        </div>
      )}
    </>
  );
}
