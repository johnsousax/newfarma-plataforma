import 'server-only';
import { db, modoTlsBanco, type ModoTls } from './db';

export type DiagnosticoBanco = {
  usuario: string;
  tls: ModoTls;
  superusuario: boolean;
  ignoraRls: boolean;
  criaObjetos: boolean;
  donoDeTabelas: number;
  apagaAuditoria: boolean;
  triggersImutaveis: boolean;
  /** Privilégio mínimo: nada acima é verdadeiro e os triggers de imutabilidade estão ativos */
  privilegioMinimo: boolean;
  pendencias: string[];
};

/** Confere, de dentro da aplicação, se a conexão do site está com privilégio mínimo e TLS verificado. */
export async function diagnosticarBanco(cliente: Pick<typeof db, '$queryRaw'> = db): Promise<DiagnosticoBanco> {
  const [r] = await cliente.$queryRaw<{
    usuario: string; superusuario: boolean; ignora_rls: boolean; cria: boolean; dono: bigint; apaga: boolean; triggers: bigint;
  }[]>`
    SELECT current_user AS usuario,
           r.rolsuper AS superusuario,
           r.rolbypassrls AS ignora_rls,
           has_schema_privilege(current_user, current_schema(), 'CREATE') AS cria,
           (SELECT count(*) FROM pg_tables t WHERE t.schemaname = current_schema() AND t.tableowner = current_user) AS dono,
           (has_table_privilege(current_user, format('%I.%I', current_schema(), 'Auditoria'), 'DELETE')
             OR has_table_privilege(current_user, format('%I.%I', current_schema(), 'Auditoria'), 'TRUNCATE')) AS apaga,
           (SELECT count(*) FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = current_schema() AND g.tgenabled <> 'D'
               AND g.tgname IN ('auditoria_sem_update', 'auditoria_sem_truncate', 'escrituracao_sem_delete', 'escrituracao_so_transmissao')) AS triggers
    FROM pg_roles r WHERE r.rolname = current_user`;
  const d = {
    usuario: r.usuario,
    tls: modoTlsBanco(),
    superusuario: r.superusuario,
    ignoraRls: r.ignora_rls,
    criaObjetos: r.cria,
    donoDeTabelas: Number(r.dono),
    apagaAuditoria: r.apaga,
    triggersImutaveis: Number(r.triggers) === 4,
  };
  const pendencias: string[] = [];
  if (d.tls !== 'verificado' && process.env.NODE_ENV === 'production') pendencias.push('Conexão com o banco sem verificação de certificado: defina DATABASE_CA_CERT.');
  if (d.superusuario) pendencias.push('O site conecta ao banco como SUPERUSUÁRIO.');
  if (d.ignoraRls) pendencias.push('O usuário do banco ignora RLS (BYPASSRLS).');
  if (d.criaObjetos) pendencias.push('O usuário do site pode criar tabelas no schema (deveria ser só o de migração).');
  if (d.donoDeTabelas > 0) pendencias.push(`O usuário do site é dono de ${d.donoDeTabelas} tabela(s) e poderia desligar as travas.`);
  if (d.apagaAuditoria) pendencias.push('O usuário do site tem permissão de DELETE/TRUNCATE na auditoria.');
  if (!d.triggersImutaveis) pendencias.push('Travas de imutabilidade da auditoria/escrituração não estão ativas.');
  const privilegioMinimo = !d.superusuario && !d.ignoraRls && !d.criaObjetos && d.donoDeTabelas === 0 && !d.apagaAuditoria && d.triggersImutaveis;
  return { ...d, privilegioMinimo, pendencias };
}
