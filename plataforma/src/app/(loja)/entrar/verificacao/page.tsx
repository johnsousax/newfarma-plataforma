import { Suspense } from 'react';
import { FormVerificacao } from '@/components/conta/FormsAcesso';
import { Icone } from '@/components/icones';

export const metadata = { title: 'Verificação em duas etapas', robots: { index: false } };

async function Form({ searchParams }: { searchParams: PageProps<'/entrar/verificacao'>['searchParams'] }) {
  const sp = await searchParams;
  return <FormVerificacao voltar={typeof sp.voltar === 'string' ? sp.voltar : undefined} />;
}

export default function Verificacao(props: PageProps<'/entrar/verificacao'>) {
  return (
    <div className="container-loja max-w-md py-10">
      <div className="cartao p-8">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-marca-50 text-marca-600"><Icone nome="cadeado" className="h-6 w-6" /></div>
        <h1 className="mb-1 text-2xl font-bold">Verificação em duas etapas</h1>
        <p className="mb-6 text-sm text-slate-500">Sua senha está certa. Para concluir, confirme que é você com o código do seu celular.</p>
        <Suspense><Form searchParams={props.searchParams} /></Suspense>
      </div>
    </div>
  );
}
