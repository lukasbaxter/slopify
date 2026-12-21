// Who is really calling. Behind a reverse proxy every request comes from
// the proxy's address; the caller's own address is in a header the proxy
// adds. That header is believed only when the request comes from a proxy
// the admin has named (TRUSTED_PROXIES): anyone else could write whatever
// they like into it.
import net from 'node:net';

export type ForwardHeader = 'x-forwarded-for' | 'x-real-ip' | 'cf-connecting-ip';
export interface ProxySettings {
  /** The proxies' addresses, as networks. Empty: there is no proxy. */
  proxies: net.BlockList;
  /** How many proxies in a row may stand in front (for x-forwarded-for). */
  hops: number;
  header: ForwardHeader;
}

/** An address as written in a header or by the socket, in its plain form; null when it is not an address. */
export function plainAddress(value: string): string | null {
  let s = value.trim();
  // "[::1]:8080" and "[::1]"
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed) s = bracketed[1]!;
  // "1.2.3.4:8080"
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  // A zone ("fe80::1%eth0") says which interface, not who.
  s = s.replace(/%.*$/, '');
  // IPv4 written as IPv6.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (mapped) s = mapped[1]!;
  return net.isIP(s) ? s.toLowerCase() : null;
}

/** Networks from a list like "10.0.0.0/8, 192.168.1.5, fd00::/8". Throws on what is not one. */
export function parseNetworks(list: string): net.BlockList {
  const out = new net.BlockList();
  for (const part of list.split(/[,\s]+/).filter(Boolean)) {
    const [address, bits] = part.split('/') as [string, string | undefined];
    const plain = plainAddress(address);
    if (!plain) throw new Error(`"${part}" is not an address or a network`);
    const family = net.isIP(plain) === 4 ? 'ipv4' : 'ipv6';
    const max = family === 'ipv4' ? 32 : 128;
    const prefix = bits === undefined ? max : Number(bits);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) throw new Error(`"${part}" is not an address or a network`);
    out.addSubnet(plain, prefix, family);
  }
  return out;
}

export const within = (address: string, networks: net.BlockList) => networks.check(address, net.isIP(address) === 4 ? 'ipv4' : 'ipv6');

const PRIVATE = parseNetworks('10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, ::1, fc00::/7, fe80::/10');
/** An address of a home or office network, a VPN, or this machine: not one from the internet. */
export const isPrivate = (address: string) => within(address, PRIVATE);

type Headers = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(',') : (v ?? ''));

/**
 * The caller's address. `peer` is where the connection comes from. Null
 * when it cannot be told: a trusted proxy that sent no usable header, or a
 * chain of nothing but proxies. Whoever asks then treats the caller as
 * unknown and trusts them with nothing.
 */
export function clientAddress(peer: string | undefined, headers: Headers, settings: ProxySettings): string | null {
  const from = plainAddress(peer ?? '');
  if (!from) return null;
  // Not from a proxy: the connection itself says who it is, and headers say nothing.
  if (!within(from, settings.proxies)) return from;
  if (settings.header !== 'x-forwarded-for') return plainAddress(one(headers[settings.header]));
  // "client, proxy1, proxy2": each proxy adds who it heard from. Read from
  // the right, past our own proxies; the first that is not one is the caller.
  const chain = one(headers['x-forwarded-for']).split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = chain.length - 1, passed = 1; i >= 0; i--, passed++) {
    const address = plainAddress(chain[i]!);
    if (!address) return null;
    if (!within(address, settings.proxies)) return address;
    if (passed >= settings.hops) return null;
  }
  return null;
}

/** Whether the caller reached the proxy (or us) over https. */
export function viaHttps(peer: string | undefined, encrypted: boolean, headers: Headers, settings: ProxySettings): boolean {
  if (encrypted) return true;
  const from = plainAddress(peer ?? '');
  if (!from || !within(from, settings.proxies)) return false;
  return one(headers['x-forwarded-proto']).split(',').pop()?.trim().toLowerCase() === 'https';
}

/** The host name the caller used, as the proxy passes it on. */
export function calledHost(peer: string | undefined, headers: Headers, settings: ProxySettings): string {
  const from = plainAddress(peer ?? '');
  const forwarded = from && within(from, settings.proxies) ? one(headers['x-forwarded-host']).split(',').pop()?.trim() : '';
  return (forwarded || one(headers.host)).toLowerCase();
}
