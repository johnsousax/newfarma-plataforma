-- Correções da vistoria NexusUp (25/11/2026).

-- V09: impressão digital da receita (detecta reuso da mesma receita em outro pedido)
ALTER TABLE "Receita" ADD COLUMN "arquivoHash" TEXT;
CREATE INDEX "Receita_arquivoHash_idx" ON "Receita"("arquivoHash");

-- V24: o banco recusa saldos impossíveis, mesmo que algum caminho do código falhe.
-- NOT VALID: vale para toda gravação nova sem reprovar a migração se já houver valor negativo antigo
-- (criado pela corrida corrigida). Depois de conferir/corrigir os dados, rode:
--   ALTER TABLE "Usuario" VALIDATE CONSTRAINT "usuario_pontos_nao_negativo"; (idem para as demais)
ALTER TABLE "Usuario" ADD CONSTRAINT "usuario_pontos_nao_negativo" CHECK ("pontos" >= 0) NOT VALID;
ALTER TABLE "Cupom" ADD CONSTRAINT "cupom_usos_nao_negativo" CHECK ("usos" >= 0) NOT VALID;
ALTER TABLE "Lote" ADD CONSTRAINT "lote_quantidades_validas" CHECK ("quantidade" >= 0 AND "reservado" >= 0 AND "reservado" <= "quantidade") NOT VALID;
