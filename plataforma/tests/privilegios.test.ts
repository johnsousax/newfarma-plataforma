// Prova de ponta a ponta do script de privilégio mínimo: banco novo no schema "newfarma",
// migrações como superusuário, script de papéis e conexão como o usuário do site.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { diagnosticarBanco } from '@/server/seguranca-banco';
import { db } from '@/server/db';

const SENHA_APP = 'senha-teste-app-' + Math.random().toString(36).slice(2);
const SENHA_MIG = 'senha-teste-mig-' + Math.random().toString(36).slice(2);
const base = new URL(process.env.DATABASE_URL!);
const NOME = base.pathname.slice(1).replace(/_teste$/, '') + '_privilegios';
const urlBanco = (usuario?: string, senha?: string, extra = '') => {
  const u = new URL(base.toString());
  u.pathname = `/${NOME}`;
  if (usuario) { u.username = usuario; u.password = senha!; }
  return u.toString() + extra;
};

let app: pg.Client;
let appPrisma: PrismaClient;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${NOME}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${NOME}"`);
  await admin.end();
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: urlBanco(undefined, undefined, '?schema=newfarma'), DATABASE_URL_MIGRACAO: urlBanco(undefined, undefined, '?schema=newfarma') }, stdio: 'ignore' });

  const sql = fs.readFileSync(path.resolve('prisma/sql/papeis-privilegio-minimo.sql'), 'utf8')
    .replace('TROQUE-POR-SENHA-FORTE-MIGRACAO', SENHA_MIG).replace('TROQUE-POR-SENHA-FORTE-APP', SENHA_APP);
  const dono = new pg.Client({ connectionString: urlBanco() });
  await dono.connect();
  await dono.query(sql);
  // Papéis são do cluster: garante a senha desta execução mesmo se já existirem
  await dono.query(`ALTER ROLE newfarma_app PASSWORD '${SENHA_APP}'`);
  await dono.query(`ALTER ROLE newfarma_migracao PASSWORD '${SENHA_MIG}'`);
  await dono.end();

  app = new pg.Client({ connectionString: urlBanco('newfarma_app', SENHA_APP) });
  await app.connect();
  appPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: urlBanco('newfarma_app', SENHA_APP) }, { schema: 'newfarma' }) });
}, 180_000);

afterAll(async () => {
  await app?.end();
  await appPrisma?.$disconnect();
});

describe('banco com privilégio mínimo (script prisma/sql)', () => {
  it('o usuário do site grava dados mas não altera estrutura nem apaga auditoria', async () => {
    await app.query(`INSERT INTO "Auditoria" ("acao", "hashAnterior", "hash") VALUES ('teste', 'GENESIS', 'x')`);
    await expect(app.query(`DELETE FROM "Auditoria"`)).rejects.toThrow(/permission denied|imutável/);
    await expect(app.query(`TRUNCATE "Auditoria"`)).rejects.toThrow(/permission denied|imutável/);
    await expect(app.query(`CREATE TABLE "Invasor" (x int)`)).rejects.toThrow(/permission denied/);
    await expect(app.query(`ALTER TABLE "Auditoria" DISABLE TRIGGER USER`)).rejects.toThrow(/must be owner|permission denied/);
    await expect(app.query(`DROP TABLE "Produto"`)).rejects.toThrow(/must be owner|permission denied/);
    await expect(app.query(`SELECT * FROM "_prisma_migrations"`)).rejects.toThrow(/permission denied/);
  });

  it('o diagnóstico reconhece o privilégio mínimo — e aponta o superusuário do ambiente de teste', async () => {
    const d = await diagnosticarBanco(appPrisma);
    expect(d.usuario).toBe('newfarma_app');
    expect(d.privilegioMinimo).toBe(true);
    const s = await diagnosticarBanco(db);
    expect(s.superusuario).toBe(true);
    expect(s.privilegioMinimo).toBe(false);
    expect(s.pendencias.join(' ')).toMatch(/SUPERUSUÁRIO/);
  });
});
