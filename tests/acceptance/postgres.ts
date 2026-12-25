import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

export interface TestDatabase {
  url: string;
  /** Each table, column, type, constraint and enum value that is not part of PostgreSQL. */
  schema(): Promise<string[]>;
  /** All data as text, with binary data in hexadecimal. */
  dump(): Promise<string>;
  /** Runs SQL, for example to make the database refuse some data. */
  run(sql: string): Promise<string>;
  stop(): Promise<void>;
}

const SCHEMA_QUERY = `
  with own as (
    select oid, nspname from pg_namespace
    where nspname <> 'information_schema' and nspname not like 'pg\\_%'
  )
  select format('column %s.%s.%s %s', nspname, relname, attname, format_type(atttypid, atttypmod))
    from pg_attribute
    join pg_class on pg_class.oid = attrelid and relkind in ('r', 'p', 'v', 'm')
    join own on own.oid = relnamespace
    where attnum > 0 and not attisdropped
  union all
  select format('constraint %s.%s %s', nspname, conname, pg_get_constraintdef(pg_constraint.oid))
    from pg_constraint join own on own.oid = connamespace
  union all
  select format('enum %s.%s %s', nspname, typname, enumlabel)
    from pg_enum
    join pg_type on pg_type.oid = enumtypid
    join own on own.oid = typnamespace
  order by 1`;

/** Starts an empty PostgreSQL of the version that Primrow uses. It keeps its data in memory. */
export async function startPostgres(): Promise<TestDatabase> {
  const id = await docker(
    ...["run", "--detach", "--rm", "--publish", "127.0.0.1::5432"],
    ...["--tmpfs", "/var/lib/postgresql", "--env", "POSTGRES_PASSWORD=test", "postgres:18"],
  );
  const stop = async () => void (await docker("rm", "--force", "--volumes", id));
  const psql = (sql: string) => docker("exec", id, "psql", "-U", "postgres", "-tAc", sql);
  try {
    for (let tries = 0; ; tries++) {
      try {
        // The -h option prevents a false result from the temporary server of the first start.
        await docker("exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres");
        break;
      } catch (error) {
        if (tries === 150) throw error;
        await sleep(200);
      }
    }
    const address = await docker("port", id, "5432/tcp");
    return {
      url: `postgres://postgres:test@${address}/postgres`,
      schema: async () => (await psql(SCHEMA_QUERY)).split("\n"),
      run: psql,
      dump: () =>
        docker(
          "exec",
          id,
          "pg_dump",
          "-U",
          "postgres",
          "--data-only",
          "--inserts",
          "--restrict-key=test",
        ),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
