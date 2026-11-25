-- Índice HMAC do telefone do cliente: o telefone passa a ser gravado cifrado (cifragem transparente)
-- e o WhatsApp localiza o cadastro por este índice. Preenchido por scripts/recifrar.ts nos dados antigos.
ALTER TABLE "Usuario" ADD COLUMN "telefoneHash" TEXT;
CREATE INDEX "Usuario_telefoneHash_idx" ON "Usuario"("telefoneHash");
