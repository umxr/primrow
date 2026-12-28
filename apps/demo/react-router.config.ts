// It must be the first import, because address.ts reads the settings.
import "./env-file.ts";
import type { Config } from "@react-router/dev/config";
import { BASE } from "./address.ts";

export default {
  ssr: true,
  basename: BASE || "/",
  routeDiscovery: { mode: "initial" },
} satisfies Config;
