// Destinos de redirecionamento e links internos.
// Navegadores tratam "\" como "/" e descartam TAB/quebras de linha em URLs: "/\evil.com" e "/<TAB>/evil.com"
// viram "//evil.com" (outro site). Por isso a validação resolve a URL como o navegador faria (V12).

const BASE = 'http://interno.invalido';

/** Para onde voltar depois do login (parâmetro `voltar`): só caminhos do próprio site. */
export function destinoSeguro(v: unknown, padrao: string): string {
  const s = String(v ?? '');
  if (!s.startsWith('/') || s.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(s) || /%(5c|2f|09|0a|0d)/i.test(s.slice(0, 4))) return padrao;
  try {
    const u = new URL(s, BASE);
    if (u.origin !== BASE) return padrao;
    return u.pathname + u.search + u.hash;
  } catch {
    return padrao;
  }
}

/** Link de banner: só caminhos do próprio site (sem "//dominio", barra invertida ou protocolo). */
export const linkInternoSeguro = (link: string) => /^\/(?![/\\])[\w\-/?=&%.]*$/.test(link) && destinoSeguro(link, '') === link;
