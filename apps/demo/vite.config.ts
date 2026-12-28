// It must be the first import, because address.ts reads the settings.
import "./env-file.ts";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";
import { BASE } from "./address.ts";

// The build writes this value into the files for the browser, and all people can read them.
const key = process.env.VITE_PRIMROW_KEY;
if (key && !key.startsWith("pk_")) {
  throw new Error("VITE_PRIMROW_KEY must have a public key, which starts with pk_.");
}

export default defineConfig({
  base: `${BASE}/`,
  plugins: [reactRouter()],
  // The parts of the example shop must use the same copy of React.
  resolve: { dedupe: ["react", "react-dom", "react-router"] },
});
