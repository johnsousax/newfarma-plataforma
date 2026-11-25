-- ============================================================================================
-- Papéis de banco com PRIVILÉGIO MÍNIMO — New Farma Popular
-- (equivalente web do item "trocar credencial padrão do banco" do relatório NexusUp)
--
-- Rode UMA vez como administrador do banco (no Supabase: SQL Editor, usuário postgres), trocando
-- as senhas abaixo por valores longos e aleatórios (ex.: `openssl rand -base64 32`).
--
--   newfarma_migracao  → dono do schema. Só o CI/deploy usa (DATABASE_URL_MIGRACAO). Cria e altera tabelas.
--   newfarma_app       → o site. Lê e grava dados; NÃO cria/altera/apaga tabelas, NÃO desliga triggers,
--                        NÃO apaga auditoria nem escrituração ANVISA, NÃO faz TRUNCATE.
--
-- Depois: DATABASE_URL (Vercel) usa newfarma_app; DATABASE_URL_MIGRACAO (GitHub Actions) usa newfarma_migracao.
-- A tela Painel › Saúde do sistema confirma se a conexão do site está com privilégio mínimo.
-- ============================================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newfarma_migracao') THEN
    CREATE ROLE newfarma_migracao LOGIN PASSWORD 'TROQUE-POR-SENHA-FORTE-MIGRACAO' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newfarma_app') THEN
    CREATE ROLE newfarma_app LOGIN PASSWORD 'TROQUE-POR-SENHA-FORTE-APP' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

-- Tempo máximo de consulta/ociosidade da aplicação (evita conexões presas e consultas abusivas)
ALTER ROLE newfarma_app SET statement_timeout = '30s';
ALTER ROLE newfarma_app SET idle_in_transaction_session_timeout = '60s';

CREATE SCHEMA IF NOT EXISTS newfarma AUTHORIZATION newfarma_migracao;
ALTER SCHEMA newfarma OWNER TO newfarma_migracao;
REVOKE ALL ON SCHEMA newfarma FROM PUBLIC;
GRANT USAGE ON SCHEMA newfarma TO newfarma_app;          -- sem CREATE: a aplicação não cria objetos

-- Tabelas já existentes passam a pertencer ao papel de migração
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'newfarma' LOOP
    EXECUTE format('ALTER TABLE newfarma.%I OWNER TO newfarma_migracao', t.tablename);
  END LOOP;
  FOR t IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'newfarma' LOOP
    EXECUTE format('ALTER SEQUENCE newfarma.%I OWNER TO newfarma_migracao', t.sequence_name);
  END LOOP;
END $$;

-- Dados: leitura e escrita comuns (sem TRUNCATE, REFERENCES, TRIGGER)
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA newfarma TO newfarma_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA newfarma TO newfarma_app;
-- Registros imutáveis: só inserir e ler (os triggers também barram; aqui é a segunda camada)
REVOKE UPDATE, DELETE ON newfarma."Auditoria" FROM newfarma_app;
REVOKE UPDATE, DELETE ON newfarma."Escrituracao" FROM newfarma_app;
GRANT UPDATE ("transmitidoSngpc") ON newfarma."Escrituracao" TO newfarma_app;
-- Tabela interna do Prisma: a aplicação não mexe
REVOKE ALL ON newfarma."_prisma_migrations" FROM newfarma_app;

-- Tabelas criadas por migrações futuras recebem os mesmos direitos automaticamente
ALTER DEFAULT PRIVILEGES FOR ROLE newfarma_migracao IN SCHEMA newfarma
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO newfarma_app;
ALTER DEFAULT PRIVILEGES FOR ROLE newfarma_migracao IN SCHEMA newfarma
  GRANT USAGE, SELECT ON SEQUENCES TO newfarma_app;

-- O papel da aplicação procura as tabelas no schema da farmácia
ALTER ROLE newfarma_app SET search_path = newfarma;
ALTER ROLE newfarma_migracao SET search_path = newfarma;
