import { Request } from 'express';
import net from 'net';

/**
 * Official Cloudflare IPv4 CIDR ranges (https://www.cloudflare.com/ips-v4)
 */
export const CLOUDFLARE_IPV4_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

/**
 * Official Cloudflare IPv6 CIDR ranges (https://www.cloudflare.com/ips-v6)
 */
export const CLOUDFLARE_IPV6_CIDRS = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

/**
 * Internal RFC1918 / loopback / link-local CIDRs representing in-cluster Cilium Envoy / kube-proxy hops
 */
export const INTERNAL_CLUSTER_PROXY_CIDRS = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
];

const cloudflareBlockList = new net.BlockList();
for (const cidr of CLOUDFLARE_IPV4_CIDRS) {
  const [network, prefix] = cidr.split('/');
  cloudflareBlockList.addSubnet(network, Number(prefix), 'ipv4');
}
for (const cidr of CLOUDFLARE_IPV6_CIDRS) {
  const [network, prefix] = cidr.split('/');
  cloudflareBlockList.addSubnet(network, Number(prefix), 'ipv6');
}

const internalProxyBlockList = new net.BlockList();
for (const cidr of INTERNAL_CLUSTER_PROXY_CIDRS) {
  const [network, prefix] = cidr.split('/');
  internalProxyBlockList.addSubnet(network, Number(prefix), 'ipv4');
}
internalProxyBlockList.addAddress('::1', 'ipv6');
internalProxyBlockList.addSubnet('fc00::', 7, 'ipv6');
internalProxyBlockList.addSubnet('fe80::', 10, 'ipv6');

/**
 * Normalizes an IP string (strips IPv4-mapped IPv6 prefix `::ffff:` and port suffixes).
 */
export function normalizeIp(rawIp?: string | null): string {
  if (!rawIp || typeof rawIp !== 'string') return '';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  // Strip port from IPv4:port if present
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }
  return net.isIP(ip) ? ip : '';
}

export function isCloudflareIp(rawIp?: string | null): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  const family = net.isIP(ip);
  if (family === 4) return cloudflareBlockList.check(ip, 'ipv4');
  if (family === 6) return cloudflareBlockList.check(ip, 'ipv6');
  return false;
}

export function isInternalClusterProxyIp(rawIp?: string | null): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  const family = net.isIP(ip);
  if (family === 4) return internalProxyBlockList.check(ip, 'ipv4');
  if (family === 6) return internalProxyBlockList.check(ip, 'ipv6');
  return false;
}

/**
 * Resolves the authoritative client IP using a strict, spoof-resistant trust boundary:
 *
 * Traffic Path:
 *   Client -> Cloudflare (optional/expected) -> DO L4 LoadBalancer -> Cilium Envoy Gateway -> Express
 *
 * Security Rules:
 * 1. If the immediate socket peer (`req.socket.remoteAddress`) is NOT an internal cluster proxy
 *    and NOT a Cloudflare IP, ignore all forwarded headers (`X-Forwarded-For`, `CF-Connecting-IP`)
 *    and return the socket peer IP directly.
 * 2. If the immediate socket peer IS an internal cluster proxy (e.g., Cilium Envoy):
 *    - Parse `X-Forwarded-For` from right to left ( stripping any trailing internal cluster hops).
 *    - The rightmost external IP in `X-Forwarded-For` is the peer that connected to Cilium Envoy.
 *    - ONLY if that rightmost external hop (or the socket peer itself) belongs to a verified
 *      Cloudflare CIDR do we trust Cloudflare's forwarded client IP (the hop immediately preceding
 *      Cloudflare in `X-Forwarded-For`, or `CF-Connecting-IP`).
 *    - If the peer that connected to Cilium Envoy is NOT a Cloudflare IP (direct-origin access),
 *      any client-supplied `CF-Connecting-IP` or leftward `X-Forwarded-For` entries are rejected
 *      as untrusted/forged, and the rightmost external hop is returned.
 */
export function resolveVerifiedClientIp(req: Pick<Request, 'headers' | 'socket' | 'ip'>): string {
  const socketIp = normalizeIp(req.socket?.remoteAddress) || normalizeIp(req.ip) || '127.0.0.1';

  const socketIsInternal = isInternalClusterProxyIp(socketIp);
  const socketIsCloudflare = isCloudflareIp(socketIp);

  // Direct external connection to Express (neither internal cluster proxy nor Cloudflare)
  if (!socketIsInternal && !socketIsCloudflare) {
    return socketIp;
  }

  const rawXff = req.headers?.['x-forwarded-for'];
  const xffHeader = Array.isArray(rawXff) ? rawXff.join(',') : (rawXff || '');
  const xffChain = xffHeader
    .split(',')
    .map(part => normalizeIp(part))
    .filter(Boolean);

  // Strip any trailing internal cluster proxy hops from the right of XFF
  while (xffChain.length > 1 && isInternalClusterProxyIp(xffChain[xffChain.length - 1])) {
    xffChain.pop();
  }

  // Case A: Socket peer itself is Cloudflare, or rightmost external XFF hop is Cloudflare
  if (socketIsCloudflare) {
    const cfConnectingIp = normalizeIp(req.headers?.['cf-connecting-ip'] as string);
    if (cfConnectingIp) return cfConnectingIp;
    if (xffChain.length > 0) return xffChain[xffChain.length - 1];
    return socketIp;
  }

  if (xffChain.length === 0) {
    // No valid XFF header; do NOT trust CF-Connecting-IP when socket is only an internal proxy
    // unless verified by a Cloudflare hop.
    return socketIp;
  }

  const gatewayConnectingPeer = xffChain[xffChain.length - 1];

  // Check if the peer that connected to the Gateway is a verified Cloudflare edge node
  if (isCloudflareIp(gatewayConnectingPeer)) {
    // Walk left past any contiguous Cloudflare hops to find the client IP that connected to Cloudflare
    let idx = xffChain.length - 1;
    while (idx >= 0 && isCloudflareIp(xffChain[idx])) {
      idx--;
    }
    if (idx >= 0) {
      return xffChain[idx];
    }
    const cfConnectingIp = normalizeIp(req.headers?.['cf-connecting-ip'] as string);
    if (cfConnectingIp) {
      return cfConnectingIp;
    }
    return gatewayConnectingPeer;
  }

  // Direct-origin access through the Gateway (not via Cloudflare):
  // Ignore CF-Connecting-IP and ignore all leftward (client-forged) X-Forwarded-For entries!
  return gatewayConnectingPeer;
}
