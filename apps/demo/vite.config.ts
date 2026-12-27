import { existsSync } from "node:fs";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// Vite gives the browser only the names with VITE_. The server also needs the others.
if (existsSync(".env")) process.loadEnvFile(".env");

// The build writes this value into the files for the browser, and all people can read them.
if (process.env.VITE_PRIMROW_KEY?.startsWith("sk_")) {
  throw new Error("VITE_PRIMROW_KEY has a secret key. Use the public key, which starts with pk_.");
}

export default defineConfig({
  plugins: [reactRouter()],
  // The parts of the example shop must use the same copy of React.
  resolve: { dedupe: ["react", "react-dom", "react-router"] },
});
