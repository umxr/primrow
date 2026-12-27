import { BlockList, isIP } from "node:net";

/** The addresses that are not on the public internet, from the registries of IANA. */
const PRIVATE_IPV4 = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  // The clouds give the secrets of a server here.
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const;
/** Parts of 2000::/3 that can contain a private IPv4 address, or that no server has. */
const SPECIAL_IPV6 = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const;

const refused = new BlockList();
for (const [net, bits] of PRIVATE_IPV4) refused.addSubnet(net, bits, "ipv4");
for (const [net, bits] of SPECIAL_IPV6) refused.addSubnet(net, bits, "ipv6");
/** All public addresses of IPv6. An IPv4 address in the form of IPv6 is not a part of it. */
const publicIpv6 = new BlockList();
publicIpv6.addSubnet("2000::", 3, "ipv6");

/** A name with one private address is not safe, because the connection can use each of them. */
export const arePublic = (addresses: string[]) =>
  addresses.length > 0 && addresses.every(isPublicAddress);

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !refused.check(address, "ipv4");
    case 6:
      return publicIpv6.check(address, "ipv6") && !refused.check(address, "ipv6");
    default:
      return false;
  }
}
