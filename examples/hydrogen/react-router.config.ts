import type { Config } from "@react-router/dev/config";

// A shop with few pages needs no additional requests to find them.
export default { ssr: true, routeDiscovery: { mode: "initial" } } satisfies Config;
