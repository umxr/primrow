import { isIPv4, isIPv6 } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

/**
 * The network of an IPv6 address. One person usually has a full network of addresses. The URL
 * parser writes each address in one way, without leading zeros and without an IPv4 part.
 */
function networkOf(address: string): string {
  const [start = "", end] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const groups = start ? start.split(":") : [];
  if (end !== undefined) {
    const last = end ? end.split(":") : [];
    groups.push(...Array<string>(8 - groups.length - last.length).fill("0"), ...last);
  }
  return groups.slice(0, 4).join(":");
}

/**
 * Gives a name for the client that sent a request. Each proxy adds the address of its own client at
 * the end of `X-Forwarded-For`, so only the last ones are true. A client can write all others.
 */
export function clientOf(
  {
    socket = "",
    forwardedFor = "",
  }: { socket?: string | undefined; forwardedFor?: string | undefined },
  trustedProxies: number,
): string {
  const forwarded = forwardedFor.split(",").at(-trustedProxies)?.trim();
  const address = ((trustedProxies > 0 && forwarded) || socket)
    // Some proxies add the port, and it is different for each connection.
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1")
    .replace(/^\[(.*)\](:\d+)?$/, "$1")
    .replace(/^::ffff:(?=\d+\.)/i, "");
  if (isIPv4(address)) return address;
  return isIPv6(address) ? networkOf(address.replace(/%.*$/, "")) : socket;
}

/**
 * The network of a client that can belong to one customer. A provider can give 65,536 networks of
 * IPv6 to a customer, and each of them is a different client. An IPv4 address stays as it is.
 */
export const siteOf = (client: string) => client.split(":").slice(0, 3).join(":");

/**
 * Gives undefined without the setting. All clients can then have the address of one proxy, and a
 * limit for it would let one client stop the others.
 */
export const clientOfRequest = (c: Context, trustedProxies: number | undefined) =>
  trustedProxies === undefined
    ? undefined
    : clientOf(
        {
          socket: getConnInfo(c).remote.address,
          forwardedFor: c.req.header("x-forwarded-for"),
        },
        trustedProxies,
      );
