import { describe, it, expect, vi } from 'vitest';
import { db } from '@/server/db';

// Fora do Next não há escopo de requisição: connection() vira no-op
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), connection: async () => {} }));

describe('rotinas sem processo contínuo (Vercel)', () => {
  it('carona no tráfego roda no máximo uma vez por minuto em toda a rede', async () => {
    const pedidos = await import('@/server/pedidos');
    const espiao = vi.spyOn(pedidos, 'expirarPagamentosPendentes');
    await db.limiteTaxa.deleteMany({ where: { chave: 'rotina:geral' } });
    const { rotinasSeVencidas } = await import('@/server/rotinas');
    await Promise.all([rotinasSeVencidas(), rotinasSeVencidas(), rotinasSeVencidas()]);
    await rotinasSeVencidas();
    expect(espiao).toHaveBeenCalledTimes(1);
    // Janela vencida: roda de novo
    await db.limiteTaxa.update({ where: { chave: 'rotina:geral' }, data: { expiraEm: new Date(Date.now() - 1000) } });
    await rotinasSeVencidas();
    expect(espiao).toHaveBeenCalledTimes(2);
    espiao.mockRestore();
  });

  it('a rota do cron recusa chamada sem o CRON_SECRET', async () => {
    const { GET } = await import('@/app/api/cron/rotinas/route');
    const anterior = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'segredo-de-teste-do-cron';
    try {
      expect((await GET(new Request('http://x/api/cron/rotinas'))).status).toBe(401);
      expect((await GET(new Request('http://x/api/cron/rotinas', { headers: { authorization: 'Bearer errado' } }))).status).toBe(401);
      const ok = await GET(new Request('http://x/api/cron/rotinas', { headers: { authorization: 'Bearer segredo-de-teste-do-cron' } }));
      expect(ok.status).toBe(200);
      expect((await ok.json()).ok).toBe(true);
    } finally {
      process.env.CRON_SECRET = anterior;
    }
  });
});
