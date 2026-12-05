import type { NextConfig } from 'next';

const producao = process.env.NODE_ENV === 'production';

// Cabeçalhos de segurança para todas as respostas
const seguranca = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self), payment=(self)' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
  {
    key: 'Content-Security-Policy',
    // 'unsafe-inline' em script: o pré-render parcial (PPR) gera HTML estático reaproveitado entre
    // visitantes, o que impede nonce por requisição. A proteção contra XSS vem do React (escapa tudo),
    // de nenhum HTML de usuário ser renderizado e das demais diretivas (sem eval em produção, sem
    // objetos, sem frames, sem envio de formulário ou conexão para fora).
    value: [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${producao ? '' : " 'unsafe-eval'"}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      "connect-src 'self' https://viacep.com.br",
      "manifest-src 'self'",
      "worker-src 'self' blob:",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      ...(producao ? ['upgrade-insecure-requests'] : []),
    ].join('; '),
  },
  ...(producao ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }] : []),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  serverExternalPackages: ['embedded-postgres'],
  experimental: { serverActions: { bodySizeLimit: '6mb' } },
  async headers() {
    return [{ source: '/:path*', headers: seguranca }];
  },
  // Endereços da versão de 27/11, unificada com a tela de segurança da conta
  async redirects() {
    return [
      { source: '/admin/seguranca', destination: '/conta/seguranca', permanent: true },
      { source: '/entrar/codigo', destination: '/entrar/verificacao', permanent: true },
    ];
  },
  turbopack: {
    rules: {
      '*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' },
    },
  },
};

export default nextConfig;
