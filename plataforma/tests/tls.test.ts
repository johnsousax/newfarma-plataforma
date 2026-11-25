import { describe, it, expect, afterEach } from 'vitest';
import { configuracaoTls } from '@/server/conexao-banco';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIBteste\n-----END CERTIFICATE-----';

afterEach(() => { delete process.env.DATABASE_CA_CERT; delete process.env.DATABASE_SSL; });

describe('TLS da conexão com o banco', () => {
  it('com o CA configurado, verifica o certificado do servidor (PEM ou base64)', () => {
    process.env.DATABASE_CA_CERT = PEM;
    expect(configuracaoTls('db.supabase.co')).toEqual({ ssl: { ca: PEM, rejectUnauthorized: true }, modo: 'verificado' });
    process.env.DATABASE_CA_CERT = Buffer.from(PEM).toString('base64');
    expect(configuracaoTls('db.supabase.co').ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
  });

  it('banco remoto sem CA nunca fica sem criptografia', () => {
    expect(configuracaoTls('aws-0-sa-east-1.pooler.supabase.com').modo).toBe('sem-verificacao');
    expect(configuracaoTls('banco.exemplo.com.br').ssl).toEqual({ rejectUnauthorized: false });
  });

  it('desenvolvimento local sem TLS, com opção de exigir', () => {
    expect(configuracaoTls('localhost')).toEqual({ ssl: false, modo: 'desligado' });
    process.env.DATABASE_SSL = 'require';
    expect(configuracaoTls('localhost').modo).toBe('sem-verificacao');
  });
});
