import { Pool, type PoolConfig } from "pg";

export function connectDatabase(connectionString: string, options: PoolConfig = {}): Pool {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    // PostgreSQL can compile a query before it runs it. Our queries are short, but after an import it
    // expects expensive ones. It then compiled for 140 ms before each query of 17 ms.
    onConnect: (client) => client.query("set jit = off"),
    ...options,
  });
  // Without this listener, a lost idle connection stops the process.
  pool.on("error", (error) => console.error("Database connection lost:", error.message));
  return pool;
}
