const FALLBACK = '/problems';

/**
 * Where to go after logging in. Only a path on this site: the value comes from
 * the address bar, so anyone can put anything in it.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return FALLBACK;
  const base = 'http://this-site.invalid';
  // The parser treats backslashes and `//` as browsers do, and drops tabs and newlines.
  const url = new URL(value, base);
  if (url.origin !== base || url.pathname.startsWith('//')) return FALLBACK;
  return `${url.pathname}${url.search}`;
}
