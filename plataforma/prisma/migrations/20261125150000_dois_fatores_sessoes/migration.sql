-- Verificação em duas etapas, controle de sessões, limite de tentativas compartilhado e validade do
-- link do entregador.
ALTER TABLE "Usuario" ADD COLUMN "totpSegredoCifrado" TEXT;
ALTER TABLE "Usuario" ADD COLUMN "totpAtivoEm" TIMESTAMP(3);
ALTER TABLE "Usuario" ADD COLUMN "totpUltimoPasso" INTEGER;
ALTER TABLE "Usuario" ADD COLUMN "codigosRecuperacao" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Sessao" ADD COLUMN "mfaPendente" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Sessao" ADD COLUMN "tentativasMfa" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sessao" ADD COLUMN "reautenticadoEm" TIMESTAMP(3);
ALTER TABLE "Sessao" ADD COLUMN "ultimoUsoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "LimiteTaxa" (
    "chave" TEXT NOT NULL,
    "contagem" INTEGER NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LimiteTaxa_pkey" PRIMARY KEY ("chave")
);
CREATE INDEX "LimiteTaxa_expiraEm_idx" ON "LimiteTaxa"("expiraEm");

ALTER TABLE "Motoboy" ADD COLUMN "tokenExpiraEm" TIMESTAMP(3);
-- Links já emitidos passam a valer por mais 90 dias
UPDATE "Motoboy" SET "tokenExpiraEm" = CURRENT_TIMESTAMP + INTERVAL '90 days' WHERE "tokenExpiraEm" IS NULL;
