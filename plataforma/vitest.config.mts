import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      'server-only': path.resolve(import.meta.dirname, 'tests/vazio.ts'),
    },
  },
  test: {
    environment: 'node',
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // 2FA obrigatório da equipe fica desligado por padrão nos testes; tests/seguranca.test.ts liga e testa
    env: { VITEST: '1', EXIGIR_2FA_EQUIPE: '0' },
  },
});
