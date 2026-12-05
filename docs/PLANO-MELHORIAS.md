✅ (27/11: `/api/cron/cobrancas`) |✅ (27/11: cotação) |✅ (27/11: entrada por XML ou chave) |✅ (27/11: `/consulta-preco`) |✅ (27/11: inventário) |✅ (27/11: crediário e convênios) |✅ (27/11: comissão) |✅ (27/11: pré-venda e orçamento) |# Plano de melhorias — New Farma Popular

Origem: relatórios NexusUp sobre o DNA Pharmacy (Relatório Completo, Pontos de Melhoria, Cenários de
Risco, Funcionalidades/Integrações/Segurança, Proposta de Serviços — 24/11/2026). Cada item do DNA foi
traduzido para o equivalente nesta plataforma web (Next.js + PostgreSQL na Vercel/Supabase).

Legenda: ✅ feito · 🔧 em andamento · ⏳ pendente · 🔑 depende de credencial/conta externa · 👤 ação do dono

## Fase 1 — Segurança, prioridade ALTA (cenários CRÍTICOS 1 e 2)

| # | Item do relatório | Equivalente na New Farma | Status |
|---|---|---|---|
| 1.1 | Credencial padrão do banco | TLS do banco **verificado** (`DATABASE_CA_CERT`); papel `newfarma_app` só com dados e `newfarma_migracao` dono; diagnóstico automático — [SEGURANCA-BANCO](SEGURANCA-BANCO.md) | ✅ código · 👤 rodar o SQL no Supabase e cadastrar o CA |
| 1.2 | Criptografia de dados (LGPD) | Cifragem transparente de telefone, endereços, endereço/CPF do pedido, lembretes de remédio, títulos do assistente, prévia do WhatsApp, dados de funcionário — [ROTACAO-DE-CHAVES](ROTACAO-DE-CHAVES.md) | ✅ · 👤 `npm run recifrar` após o deploy |
| 1.3 | Rotação de chave | Chaveiro versionado (`v2.<id>`), `APP_MASTER_KEYS_ANTIGAS`, `scripts/recifrar.ts` (testado de ponta a ponta) | ✅ |
| 1.4 | Backup criptografado + cópia externa + teste de restauração | Workflow diário: snapshot + manifesto → restauração de prova conferida → `age` → bucket externo — [BACKUP-E-RESTAURACAO](BACKUP-E-RESTAURACAO.md) | ✅ código · 👤🔑 chave age e secrets no GitHub |
| 1.5 | Auditoria contornável abrindo o banco | Triggers: auditoria e escrituração ANVISA imutáveis; cadeia assinada com HMAC (id da chave) | ✅ (verificação diária com alerta entra no 3.1/3.3) |
| 1.6 | Repositório público | Código exposto | 👤 tornar privado no GitHub |

## Fase 2 — Segurança, prioridade MÉDIA

| # | Item | Equivalente | Status |
|---|---|---|---|
| 2.1 | Perfis granulares | Permissões novas: `precos`, `ajusteEstoque`, `cancelarPedido`, `cancelarNota`, `sangria`, `exportar` (editáveis em Cargos e permissões) | ✅ |
| 2.2 | 2FA nas ações críticas | TOTP obrigatório para a equipe (telas, ações e APIs), códigos de recuperação, anti-reuso; **modo protegido** de 15 min para preço/custo, estoque, cancelamentos, notas, sangria, controlado no PDV, SNGPC, financeiro, RH, equipe, permissões, integrações e configurações | ✅ |
| 2.3 | Rastreio de sessões | Tela Minha conta › Segurança (dispositivos, encerrar), inatividade 2 h/máx. 12 h para equipe, e-mail de login em dispositivo novo, dono desconecta/redefine 2FA de funcionário | ✅ |
| 2.4 | Hardening (rede da loja → web) | Limite de tentativas no banco; IP confiável na Vercel; CSP ampliada (frames, workers, mídia, upgrade-insecure-requests) e CORP; link do motoboy com validade de 90 dias. Nonce na CSP inviável com o pré-render parcial (justificado em next.config.ts) | ✅ |
| 2.5 | Cofre de segredos + rotação | Política de rotação por credencial, idade e "Trocar" em Integrações, rotação do token do webhook do WhatsApp com reapontamento automático | ✅ |
| 2.6 | Auto-update assinado (cadeia de suprimento) | CI: `npm ci --ignore-scripts`, `npm audit signatures`, `npm audit`, tipos, lint, testes em Postgres real, build; migração pelo CI; Actions por SHA; Dependabot com quarentena de 14 dias — [ENTREGA-CONTINUA](ENTREGA-CONTINUA.md) | ✅ código · 👤 proteção da branch |
| 2.7 | Stack desatualizado | `npm audit`: 0 vulnerabilidades; React 19.3.1 e Tailwind 4.3.5 atualizados; versões com menos de 14 dias ficam para o Dependabot | ✅ |

## Fase 3 — Integrações

| # | Item | Equivalente | Status |
|---|---|---|---|
| 3.1 | Sincronização por eventos (hoje polling) | `setInterval` não roda na Vercel (serverless): trocar por Vercel Cron autenticado + webhooks; painel com pedidos novos em tempo real | ✅ Vercel Cron (`/api/cron/rotinas`, `CRON_SECRET`) + carona no tráfego com trava no banco (1x/min) · 👤 cadastrar `CRON_SECRET` na Vercel |
| 3.2 | Monitoração, retry e dead-letter | Fila de tarefas no banco (e-mail, WhatsApp, nota fiscal) com nova tentativa progressiva, fila de falhas e reprocessamento pelo painel | ⏳ |
| 3.3 | Alerta quando parceiro cair | `/api/saude` + tela "Saúde do sistema" + alerta por WhatsApp/e-mail ao dono | ⏳ |
| 3.4 | Governança de fornecedores (Bubble.io) | Documento de governança: Vercel, Supabase, Evolution, Anthropic, Resend — DPA/LGPD, região dos dados, plano de saída; exportação completa da base | ⏳ |
| 3.5 | Envio de NF por e-mail | DANFE/NFC-e por e-mail e WhatsApp ao cliente | ⏳ |

## Fase 4 — Funcionalidades que o DNA tem e a New Farma não

| # | Funcionalidade | Status |
|---|---|---|
| 4.1 | Troca e devolução com crédito do cliente (estorno de estoque e financeiro) | ⏳ |
| 4.2 | Pré-venda e orçamento (balcão → caixa) | ✅ (27/11: pré-venda e orçamento) |
| 4.3 | Comissão por vendedor + relatório | ✅ (27/11: comissão) |
| 4.4 | Crediário / convênio com empresas (limite, fatura, baixa) | ✅ (27/11: crediário e convênios) |
| 4.5 | Balanço / inventário (contagem, divergência, ajuste auditado) | ✅ (27/11: inventário) |
| 4.6 | Etiquetas de preço e de gôndola (impressão) | ⏳ |
| 4.7 | Terminal de consulta de preço (totem com leitor) | ✅ (27/11: /consulta-preco) |
| 4.8 | Entrada de nota por XML (NF-e do fornecedor → compra + lotes + custo) | ✅ (27/11: entrada por XML ou chave) |
| 4.9 | Cotação com fornecedores e comparativo | ✅ (27/11: cotação) |
| 4.10 | Cobrança automática (lembretes de vencimento do crediário/contas) | ✅ (27/11: /api/cron/cobrancas) |
| 4.11 | Relatórios de devolução, comissão e estoque | ⏳ |
| 4.12 | Contingência da NFC-e (SEFAZ fora) | ⏳ 🔑 |
| 4.13 | PBM, TEF, boletos CNAB, SNGPC transmissão, NF-e real | ⏳ 🔑 adaptadores prontos, ligar com o contrato de cada fornecedor |

## Fase 5 — Operação e entrega

| # | Item | Status |
|---|---|---|
| 5.1 | Atualização sem parada: migrações expand/contract, migração no CI antes do deploy, modo manutenção | ⏳ |
| 5.2 | Região: Vercel `iad1` (EUA) → `gru1` (São Paulo), perto do banco e do cliente | ✅ `vercel.json` (`regions: ["gru1"]`) |
| 5.3 | Testes automatizados de cada item acima | ⏳ |
| 5.4 | Relatório antes → depois (padrão NexusUp) | ⏳ |

Itens do DNA que **não se aplicam** a uma plataforma web e por quê: migração do Firebird 2.5 (aqui já é
PostgreSQL atual), compartilhamento de rede Windows e `DerrubaFirebird.exe` (não há pasta compartilhada nem
banco em arquivo local), auto-update de executáveis (substituído pela cadeia CI → Vercel, item 2.6).

## Unificação das versões (05/12/2026)

As versões de 25/11 (branch `melhorias/plano-nexusup`: segurança da Fase 1 e 2 e vistoria) e de 27/11 (`main`: ERP, nota de entrada, Focus NFe) foram juntadas:

- **Segurança:** fica a da vistoria (2FA obrigatório da equipe, modo protegido, sessões, auditoria assinada com HMAC). A tela de 2FA de 27/11 virou redirecionamento: `/admin/seguranca` → `/conta/seguranca` e `/entrar/codigo` → `/entrar/verificacao`.
- **Compatível com o que já está em produção:** códigos de recuperação de 8 caracteres (27/11) continuam valendo; a cadeia de auditoria confere os três formatos (versão 1, versão 2 de 27/11 e HMAC). Registro sem assinatura depois de 06/12/2026 é tratado como adulteração.
- **Banco:** o schema unificado é idêntico ao de produção. Única migração nova: validade de 90 dias para links de entregador que ficaram sem data.
- **👤 Depois do deploy:** cada pessoa da equipe sem 2FA será levada a ativá-lo no próximo login; rodar `npm run recifrar` (cifra telefones/endereços gravados em texto pela versão de 27/11 e preenche o índice do WhatsApp).
