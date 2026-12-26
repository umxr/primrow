import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: Object.fromEntries(
      ["/readyz", "/auth", "/v1", "/shopify"].map((path) => [path, "http://localhost:3000"]),
    ),
  },
});
