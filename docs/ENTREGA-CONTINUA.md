# Entrega contínua — do código ao ar com segurança

Equivalente web dos itens "auto-update sem verificação de assinatura" (cadeia de suprimento),
"atualização sem parada" e "componentes desatualizados" do relatório NexusUp.

## O caminho de uma mudança

1. **Pull request** para a `main`. Ninguém publica direto.
2. **CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):
   - `npm ci` instala **exatamente** o `package-lock.json`, sem rodar scripts de instalação de terceiros;
   - `npm audit signatures` confere a assinatura do registro npm de cada pacote (pacote adulterado = falha);
   - `npm audit` barra vulnerabilidade alta ou crítica;
   - tipos, lint, migrações em banco limpo, **todos os testes contra PostgreSQL real** e build de produção.
3. **Merge** só com a CI verde (regra de proteção da branch, abaixo).
4. **Migrações** aplicadas pelo CI com o usuário de migração (job `migrar-producao`). O site nunca
   altera a estrutura do banco.
5. **Vercel** publica a `main`. Se algo der errado: Vercel › Deployments › versão anterior › *Promote*
   (volta em segundos, sem parar a loja).

Todas as GitHub Actions são fixadas pelo **SHA do commit**, não por tag (uma tag pode ser movida por quem
invadir o repositório da Action). O Dependabot propõe atualizações toda segunda, só de versões
publicadas há **14 dias ou mais**, e elas também passam pela CI.

## Configurar uma vez (dono)

**GitHub › Settings:**
- *General*: repositório **privado**.
- *Branches › Add rule* para `main`: exigir pull request, exigir o check **CI / verificar**, bloquear push
  forçado e exclusão.
- *Environments › New environment* `producao`: secrets `DATABASE_URL_MIGRACAO`, `BACKUP_DATABASE_URL`,
  `DATABASE_CA_CERT` e a variável `BACKUP_AGE_RECIPIENT`. Em *Deployment protection rules*, exigir a
  aprovação do dono.
- *Code security*: ligar Dependabot alerts, Secret scanning e Push protection.

**Vercel › Project `newfarma-plataforma`:**
- *Settings › Functions › Region*: **São Paulo (gru1)**, perto do banco e dos clientes. Hoje está em
  Washington (iad1): cada consulta ao banco atravessa o continente.
- *Settings › Git*: *Production Branch* = `main`.
- *Settings › Deployment Protection*: proteger as prévias (*Vercel Authentication*).
- *Settings › Environment Variables*: `DATABASE_URL` com o usuário `newfarma_app`,
  `DATABASE_CA_CERT`, `APP_MASTER_KEY` marcada como **Sensitive**.

## Migrações sem parada (expandir → publicar → contrair)

A versão nova e a anterior convivem por alguns minutos durante a publicação. Por isso:
1. **Expandir**: só adicione colunas ou tabelas (com valor padrão ou opcionais). Nunca renomeie nem apague.
2. **Publicar** o código que usa a estrutura nova.
3. **Contrair** numa entrega seguinte: remova o que não é mais usado.

Exemplo: renomear `telefone` → criar `celular`, publicar gravando nos dois e lendo de `celular`,
copiar os dados, e só depois remover `telefone`.
