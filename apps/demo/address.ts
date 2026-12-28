// Each page uses this address, so a wrong one gives only error pages.
const address = process.env.VITE_DEMO_URL;
if (address && !(/^https?:\/\/./.test(address) && URL.canParse(address))) {
  throw new Error("VITE_DEMO_URL must be the public address of the demo, with https://.");
}

/** The part of the domain that the demo has, such as `/demo`. Empty: it has the full domain. */
export const BASE = address ? new URL(address).pathname.replace(/\/+$/, "") : "";
