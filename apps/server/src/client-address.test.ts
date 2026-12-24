import { expect, it } from "vitest";
import { clientOf } from "./client-address.ts";

const socket = "10.0.0.1";
it.each([
  ["no proxy", 0, "1.1.1.1", socket],
  ["one proxy", 1, "1.1.1.1", "1.1.1.1"],
  ["one proxy, and addresses from the client", 1, "9.9.9.9, 8.8.8.8, 1.1.1.1", "1.1.1.1"],
  ["two proxies", 2, "9.9.9.9, 1.1.1.1, 10.0.0.2", "1.1.1.1"],
  ["a request that did not use all proxies", 2, "1.1.1.1", socket],
  ["no header", 1, undefined, socket],
  ["a text that is not an address", 1, "unknown", socket],
  ["a port", 1, "1.1.1.1:5678", "1.1.1.1"],
  ["a port after an IPv6 address", 1, "[2001:db8:1:2::3]:5678", "2001:db8:1:2"],
  ["an IPv4 address in an IPv6 form", 1, "::ffff:1.1.1.1", "1.1.1.1"],
  ["an IPv6 address", 1, "2001:0DB8:1:2:3:4:5:6", "2001:db8:1:2"],
  ["a short IPv6 address", 1, "2001:db8::1", "2001:db8:0:0"],
  ["the IPv6 address of this computer", 1, "::1", "0:0:0:0"],
])("finds the client: %s", (_, trustedProxies, forwardedFor, client) => {
  expect(clientOf({ socket, forwardedFor }, trustedProxies)).toBe(client);
});
