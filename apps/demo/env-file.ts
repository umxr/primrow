// Only for the build. Vite gives the browser only the names with VITE_. The server also needs the others.
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");
