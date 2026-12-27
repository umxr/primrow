import { expect, it } from "vitest";
import { arePublic, isPublicAddress } from "./public-address.ts";

it.each([
  "1.1.1.1",
  "9.255.255.255",
  "11.0.0.0",
  "172.15.255.255",
  "172.32.0.0",
  "192.167.255.255",
  "223.255.255.255",
  "2606:4700:4700::1111",
  "2a00:1450::1",
])("permits %s", (address) => expect(isPublicAddress(address)).toBe(true));

it.each([
  "0.0.0.0",
  "10.0.0.1",
  "100.64.0.1",
  "127.0.0.1",
  "127.255.255.255",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.1.1",
  "198.18.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "::ffff:127.0.0.1",
  "::ffff:1.1.1.1",
  "::127.0.0.1",
  // NAT64 and 6to4 with a private address in them.
  "64:ff9b::a00:1",
  "2002:a00:1::",
  "2001:0:a00:1::",
  "2001:db8::1",
  "fc00::1",
  "fd12:3456::1",
  "fe80::1",
  "fe80::1%en0",
  "ff02::1",
  "localhost",
  "",
])("refuses %s", (address) => expect(isPublicAddress(address)).toBe(false));

it("refuses a name when one of its addresses is private", () => {
  expect(arePublic(["1.1.1.1", "2606:4700:4700::1111"])).toBe(true);
  expect(arePublic(["1.1.1.1", "10.0.0.1"])).toBe(false);
  expect(arePublic(["::1", "1.1.1.1"])).toBe(false);
  expect(arePublic([])).toBe(false);
});
