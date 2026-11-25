# Segurança do banco de dados

Equivalente web dos itens "credencial padrão do banco", "criptografia de dados" e "fraude interna
contornando a tela" do relatório NexusUp.

## 1. Dois usuários, cada um com o mínimo

| Usuário | Quem usa | Pode | Não pode |
|---|---|---|---|
| `newfarma_migracao` | Só o CI/deploy (`DATABASE_URL_MIGRACAO`) | Criar e alterar tabelas | — (nunca vai para a Vercel) |
| `newfarma_app` | O site (`DATABASE_URL` na Vercel) | Ler e gravar dados | Criar/alterar/apagar tabelas, desligar travas, apagar auditoria ou escrituração, `TRUNCATE` |

Script: [`plataforma/prisma/sql/papeis-privilegio-minimo.sql`](../plataforma/prisma/sql/papeis-privilegio-minimo.sql).
Rode uma vez no Supabase (SQL Editor) trocando as duas senhas. Teste automatizado:
`plataforma/tests/privilegios.test.ts`.

## 2. Registros imutáveis

A migração `auditoria_imutavel` cria triggers que recusam `UPDATE`, `DELETE` e `TRUNCATE` na trilha de
auditoria e na escrituração ANVISA (esta só aceita marcar a transmissão ao SNGPC). Como o usuário do site
não é dono das tabelas, ele não consegue desligar os triggers.

A cadeia de auditoria é assinada com HMAC (chave derivada da `APP_MASTER_KEY`, que não fica no banco).
Mesmo um superusuário que desligue as travas e recalcule os hashes é detectado: a verificação recalcula
cada assinatura (Painel › Auditoria e rotina diária).

## 3. Conexão criptografada e verificada

Defina `DATABASE_CA_CERT` na Vercel com o certificado do Supabase (Settings › Database › SSL
Configuration › Download certificate; pode colar o PEM ou o conteúdo em base64). Sem ele, a conexão é
criptografada mas sem verificar o servidor, e o painel mostra a pendência.

## 4. Conferência automática

`src/server/seguranca-banco.ts` verifica, de dentro do site: TLS, superusuário, `BYPASSRLS`, permissão
de criar objetos, posse de tabelas, `DELETE/TRUNCATE` na auditoria e se as travas estão ativas. O
resultado aparece em Painel › Saúde do sistema.
