# Plano de melhorias — New Farma Popular

Origem: relatórios NexusUp sobre o DNA Pharmacy (Relatório Completo, Pontos de Melhoria, Cenários de
Risco, Funcionalidades/Integrações/Segurança, Proposta de Serviços — 24/11/2026). Cada item do DNA foi
traduzido para o equivalente nesta plataforma web (Next.js + PostgreSQL na Vercel/Supabase).

Legenda: ✅ feito · 🔧 em andamento · ⏳ pendente · 🔑 depende de credencial/conta externa · 👤 ação do dono

## Fase 1 — Segurança, prioridade ALTA (cenários CRÍTICOS 1 e 2)

| # | Item do relatório | Equivalente na New Farma | Status |
|---|---|---|---|
| 1.1 | Credencial padrão do banco | TLS do banco **verificado** (hoje `rejectUnauthorized:false`); papel de aplicação só com DML, papel separado para migração; senha de dev aleatória | ⏳ |
| 1.2 | Criptografia de dados (LGPD) | Cifrar também telefone, nascimento, endereços, endereço do pedido, CPF na nota, dados de funcionário; histórico de compra de medicamento protegido | ⏳ |
| 1.3 | Rotação de chave | Chaveiro versionado (`v2:<id>`) — trocar `APP_MASTER_KEY` sem perder dados + script de recifragem | ⏳ |
| 1.4 | Backup criptografado + cópia externa + teste de restauração | `pg_dump` cifrado diário (GitHub Actions) para armazenamento externo + restauração automática de prova | ⏳ 🔑 |
| 1.5 | Auditoria contornável abrindo o banco | Triggers no Postgres: auditoria e escrituração ANVISA **append-only** (UPDATE/DELETE bloqueados) + verificação diária da cadeia com alerta | ⏳ |
| 1.6 | Repositório público | Código exposto | 👤 tornar privado no GitHub |

## Fase 2 — Segurança, prioridade MÉDIA

| # | Item | Equivalente | Status |
|---|---|---|---|
| 2.1 | Perfis granulares | Permissões finas: alterar preço, ajustar/baixar estoque, desconto no PDV, cancelar venda, cancelar nota, sangria, exportar dados | ⏳ |
| 2.2 | 2FA nas ações críticas | TOTP (app autenticador) obrigatório para equipe + confirmação reforçada (step-up) em: cancelar NFC-e, controlados, preço/estoque, financeiro, permissões, integrações | ⏳ |
| 2.3 | Rastreio de sessões | Tela "Sessões ativas" com revogação, expiração por inatividade da equipe, aviso de novo login | ⏳ |
| 2.4 | Hardening (rede da loja → web) | Limite de tentativas no banco (o atual em memória não vale na Vercel); IP confiável; CSP com nonce; token de webhook fora da URL; link do motoboy com expiração/revogação | ⏳ |
| 2.5 | Cofre de segredos + rotação | Segredos com versão, data de rotação, aviso de vencimento, rotação do token do webhook, escopo mínimo | ⏳ |
| 2.6 | Auto-update assinado (cadeia de suprimento) | CI no GitHub: `npm ci` com lockfile, `npm audit`, typecheck, lint, testes; deploy só com CI verde; Dependabot; Actions fixadas por SHA | ⏳ |
| 2.7 | Stack desatualizado | Auditoria de dependências e atualização das vulneráveis | ⏳ |

## Fase 3 — Integrações

| # | Item | Equivalente | Status |
|---|---|---|---|
| 3.1 | Sincronização por eventos (hoje polling) | `setInterval` não roda na Vercel (serverless): trocar por Vercel Cron autenticado + webhooks; painel com pedidos novos em tempo real | ⏳ |
| 3.2 | Monitoração, retry e dead-letter | Fila de tarefas no banco (e-mail, WhatsApp, nota fiscal) com nova tentativa progressiva, fila de falhas e reprocessamento pelo painel | ⏳ |
| 3.3 | Alerta quando parceiro cair | `/api/saude` + tela "Saúde do sistema" + alerta por WhatsApp/e-mail ao dono | ⏳ |
| 3.4 | Governança de fornecedores (Bubble.io) | Documento de governança: Vercel, Supabase, Evolution, Anthropic, Resend — DPA/LGPD, região dos dados, plano de saída; exportação completa da base | ⏳ |
| 3.5 | Envio de NF por e-mail | DANFE/NFC-e por e-mail e WhatsApp ao cliente | ⏳ |

## Fase 4 — Funcionalidades que o DNA tem e a New Farma não

| # | Funcionalidade | Status |
|---|---|---|
| 4.1 | Troca e devolução com crédito do cliente (estorno de estoque e financeiro) | ⏳ |
| 4.2 | Pré-venda e orçamento (balcão → caixa) | ⏳ |
| 4.3 | Comissão por vendedor + relatório | ⏳ |
| 4.4 | Crediário / convênio com empresas (limite, fatura, baixa) | ⏳ |
| 4.5 | Balanço / inventário (contagem, divergência, ajuste auditado) | ⏳ |
| 4.6 | Etiquetas de preço e de gôndola (impressão) | ⏳ |
| 4.7 | Terminal de consulta de preço (totem com leitor) | ⏳ |
| 4.8 | Entrada de nota por XML (NF-e do fornecedor → compra + lotes + custo) | ⏳ |
| 4.9 | Cotação com fornecedores e comparativo | ⏳ |
| 4.10 | Cobrança automática (lembretes de vencimento do crediário/contas) | ⏳ |
| 4.11 | Relatórios de devolução, comissão e estoque | ⏳ |
| 4.12 | Contingência da NFC-e (SEFAZ fora) | ⏳ 🔑 |
| 4.13 | PBM, TEF, boletos CNAB, SNGPC transmissão, NF-e real | ⏳ 🔑 adaptadores prontos, ligar com o contrato de cada fornecedor |

## Fase 5 — Operação e entrega

| # | Item | Status |
|---|---|---|
| 5.1 | Atualização sem parada: migrações expand/contract, migração no CI antes do deploy, modo manutenção | ⏳ |
| 5.2 | Região: Vercel `iad1` (EUA) → `gru1` (São Paulo), perto do banco e do cliente | ⏳ 👤 |
| 5.3 | Testes automatizados de cada item acima | ⏳ |
| 5.4 | Relatório antes → depois (padrão NexusUp) | ⏳ |

Itens do DNA que **não se aplicam** a uma plataforma web e por quê: migração do Firebird 2.5 (aqui já é
PostgreSQL atual), compartilhamento de rede Windows e `DerrubaFirebird.exe` (não há pasta compartilhada nem
banco em arquivo local), auto-update de executáveis (substituído pela cadeia CI → Vercel, item 2.6).
