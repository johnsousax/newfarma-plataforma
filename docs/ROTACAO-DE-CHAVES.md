# Criptografia de dados pessoais e rotação de chaves

## O que fica cifrado (AES-256-GCM)

| Onde | Campos | Como |
|---|---|---|
| Cliente | CPF, telefone | CPF explícito + índice HMAC; telefone transparente + índice HMAC (WhatsApp) |
| Endereços | destinatário, logradouro, número, complemento | transparente |
| Pedido | endereço de entrega, CPF na nota, observação | transparente |
| Receita | arquivo, prescritor, observação do farmacêutico | explícito + transparente |
| Assistente | mensagens, dados estruturados, título e motivo do encaminhamento | explícito + transparente |
| Lembretes | nome do medicamento, dosagem (dado de saúde) | transparente |
| WhatsApp | texto, mídia, prévia da última mensagem | explícito + transparente |
| Funcionários | CPF, Pix, RG, telefone, e-mail, endereço, observações, descrição de ocorrências (atestados) | explícito + transparente |
| Integrações | chaves de API | explícito |

"Transparente" = `src/server/cifra-campos.ts`: o código lê e grava normalmente; no banco e nos backups o
valor está cifrado. Campos cifrados não podem ser usados em filtros — a aplicação recusa.

Ficam em claro, de propósito: nome e e-mail (login e busca no painel), CEP/bairro/cidade (cálculo de
frete e zonas), itens do pedido (relatórios, curva ABC, escrituração). Esses ficam protegidos pelo
controle de acesso, pela criptografia em repouso do provedor e pelo backup cifrado.

## Chaveiro

- `APP_MASTER_KEY` — chave ATUAL: tudo que é gravado usa esta.
- `APP_MASTER_KEYS_ANTIGAS` — chaves anteriores separadas por vírgula: só servem para LER o que já existia.

Cada valor cifrado carrega o id da chave (`v2.<id>.…`), então o sistema sabe qual usar.

## Como trocar a chave (rotação)

1. Gere a nova: `npm run gerar-chave`.
2. Na Vercel: `APP_MASTER_KEYS_ANTIGAS` = chave atual; `APP_MASTER_KEY` = chave nova. Faça o deploy.
   O site já grava com a nova e lê as duas.
3. Regrave tudo com a nova: `npm run recifrar -- --simular` (conta) e depois `npm run recifrar`
   (com o `.env` apontando para produção e as mesmas duas variáveis).
4. Rode `npm run recifrar -- --simular` de novo: precisa dar **0 pendentes**.
5. **Mantenha a chave antiga em `APP_MASTER_KEYS_ANTIGAS`** enquanto existirem registros de auditoria
   assinados com ela (a trilha é imutável e não é regravada) e backups cifrados com ela.

Testado: `tests/cifra-campos.test.ts` (rotação e formato legado) e execução real no banco de
desenvolvimento (recifragem idempotente; leitura só com a chave nova; chave errada é recusada).

## Primeira implantação (dados que estavam em claro)

Depois do deploy desta versão, rode `npm run recifrar` uma vez: cifra os campos antigos e preenche os
índices de telefone. O site funciona antes disso (lê valores em claro), mas a proteção só vale depois.
