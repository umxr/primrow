import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { connectDatabase } from "./database.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await startPostgres();
}, 300_000);
afterAll(() => database?.stop());

it("does not compile the queries, also on a second connection", async () => {
  const pool = connectDatabase(database.url, { max: 2 });
  const read = () => pool.query("select pg_sleep(0.1), current_setting('jit') as jit");
  const answers = await Promise.all([read(), read()]);
  expect(pool.totalCount).toBe(2);
  expect(answers.map(({ rows }) => rows[0].jit)).toEqual(["off", "off"]);
  await pool.end();
});
