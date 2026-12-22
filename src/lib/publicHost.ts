// Server-only: the DNS half of the portal URL check (safeUrl.ts checks the text).
import { lookup } from 'dns/promises';
import { BlockList, isIPv6 } from 'net';

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
PRIVATE.addAddress('::', 'ipv6');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  return PRIVATE.check(address, isIPv6(address) ? 'ipv6' : 'ipv4');
}

/** Throws if the portal's hostname resolves to a private or loopback address. */
export async function assertPublicHost(origin: string): Promise<void> {
  // A name that does not resolve is left for the browser to report.
  const addresses = await lookup(new URL(origin).hostname, { all: true }).catch(() => []);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('The PowerSchool URL must be a public school website address, not an internal host.');
  }
}
