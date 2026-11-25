# Backup e restauração

Equivalente dos itens "criptografia de backups", "teste de restauração e cópia externa" e do cenário de
ransomware do relatório NexusUp.

## Como funciona

Todo dia às 03:30 o GitHub Actions ([`.github/workflows/backup.yml`](../.github/workflows/backup.yml)):

1. Abre um **snapshot** do banco e grava um manifesto (linhas de cada tabela, último registro da auditoria,
   migrações), tudo no mesmo instante do `pg_dump`.
2. Faz o `pg_dump` desse mesmo snapshot.
3. **Restaura numa base descartável e confere** contra o manifesto (`scripts/conferir-restauracao.mjs`).
   Um backup que não restaura não é guardado e o workflow falha (o GitHub avisa o dono por e-mail).
4. **Cifra com `age` usando só a chave PÚBLICA.** A chave privada nunca passa pelo GitHub, nem pela Vercel
   nem pelo Supabase. Quem invadir qualquer um deles não lê o backup.
5. Guarda **fora do Supabase**: bucket S3-compatível (Cloudflare R2, Backblaze B2 ou AWS), se configurado,
   e sempre como artefato do GitHub (30 dias).

Isso soma-se aos backups automáticos do próprio Supabase (ficam no mesmo fornecedor, por isso não bastam).

## Configuração (uma vez)

1. Instale o `age` no computador do dono e gere o par de chaves:
   `age-keygen -o newfarma-backup.key`. Guarde o arquivo em **dois lugares offline** (pendrive no cofre +
   gerenciador de senhas). O texto `age1…` que aparece é a chave pública.
2. No GitHub, em Settings › Environments, crie o ambiente `producao` e cadastre nele:
   - variável `BACKUP_AGE_RECIPIENT` = a chave pública `age1…`
   - secret `BACKUP_DATABASE_URL` = conexão **direta** (porta 5432, não o pooler) com `?schema=newfarma`
   - secret `DATABASE_CA_CERT` = certificado do Supabase
   - (recomendado) `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`,
     `BACKUP_S3_ENDPOINT` (R2/B2) e `BACKUP_S3_REGION`. Ative no bucket a **retenção/bloqueio de objeto**
     (Object Lock) por 30 dias: nem quem tiver a chave do bucket consegue apagar os backups (proteção
     contra ransomware).
3. Rode o workflow manualmente uma vez (Actions › Backup do banco › Run workflow).

## Restaurar de verdade

```bash
age -d -i newfarma-backup.key -o newfarma.dump newfarma-XXXX.dump.age
sha256sum -c newfarma-XXXX.dump.age.sha256          # antes de decifrar, confere o arquivo baixado
pg_restore --no-owner --no-privileges -d "<url do banco novo>" newfarma.dump
node plataforma/scripts/conferir-restauracao.mjs "<url do banco novo>?schema=newfarma" newfarma-XXXX.dump.manifesto.json
```

Depois rode `plataforma/prisma/sql/papeis-privilegio-minimo.sql` no banco novo e aponte `DATABASE_URL` para ele.
A `APP_MASTER_KEY` (e as antigas) precisam ser as mesmas da época do backup para os dados pessoais
abrirem. Guarde-as junto da chave do backup.

## Simulado trimestral (recomendado)

A cada 3 meses: baixe o backup mais recente, decifre com a chave privada, restaure num banco de teste e
rode a conferência. Anote data e resultado. É o "teste de restauração periódico" do relatório.
