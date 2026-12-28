import { existsSync } from "node:fs";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// Vite gives the browser only the names with VITE_. The server also needs the others.
if (existsSync(".env")) process.loadEnvFile(".env");

// The build writes this value into the files for the browser, and all people can read them.
const key = process.env.VITE_PRIMROW_KEY;
if (key && !key.startsWith("pk_")) {
  throw new Error("VITE_PRIMROW_KEY must have a public key, which starts with pk_.");
}

// Each page uses this address, so a wrong one gives only error pages.
const address = process.env.VITE_DEMO_URL;
if (address && !(/^https?:\/\/./.test(address) && URL.canParse(address))) {
  throw new Error("VITE_DEMO_URL must be the public address of the demo, with https://.");
}

export default defineConfig({
  plugins: [reactRouter()],
  // The parts of the example shop must use the same copy of React.
  resolve: { dedupe: ["react", "react-dom", "react-router"] },
});
