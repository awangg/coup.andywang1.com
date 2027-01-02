import type { IncomingMessage } from 'node:http';

/**
 * Who a request is from, for limits that are per person. Behind reverse proxies, set TRUST_PROXY to how many
 * there are, or everyone seems to be the proxy. It must not be set otherwise, since browsers could then lie.
 */
export function addressOf(req: IncomingMessage): string {
  const proxies = Number(process.env.TRUST_PROXY) || 0;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return network((proxies && forwarded.at(-proxies)) || req.socket.remoteAddress || '');
}

/** An IPv4 address, or the first half of an IPv6 one, since one person usually has all of the second half. */
export function network(ip: string): string {
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1); // ::ffff:1.2.3.4 is IPv4
  const [head, tail] = ip.split('::').map(part => part.split(':').filter(Boolean));
  const zeros = tail ? Array(Math.max(0, 8 - head.length - tail.length)).fill('0') : [];
  return [...head, ...zeros, ...tail ?? []].slice(0, 4).join(':');
}

/** Whether a WebSocket is from our own pages. Other sites can open them too, but browsers say which site it was. */
export function isOurs({ headers }: IncomingMessage): boolean {
  if (headers.origin === undefined) return true; // not a browser
  const host = URL.parse(headers.origin)?.host;
  return !!host && [headers.host, headers['x-forwarded-host'], process.env.SITE_HOST].includes(host);
}
