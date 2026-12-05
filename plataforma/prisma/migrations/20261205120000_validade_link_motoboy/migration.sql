-- Unificação das versões de 25/11 e 27/11: o link do app do entregador passou a ter validade, e cadastros
-- feitos pela versão de 27/11 ficaram sem data (seriam recusados). Dá 90 dias a esses links. Idempotente.
UPDATE "Motoboy" SET "tokenExpiraEm" = CURRENT_TIMESTAMP + INTERVAL '90 days' WHERE "tokenExpiraEm" IS NULL;
