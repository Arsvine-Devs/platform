import { readFile } from "node:fs/promises";
import { getContentDb } from "@arsvine/core-db";
import { loadProjectEnv } from "@arsvine/env/dotenv";

loadProjectEnv();

const sql = await readFile(
  new URL("../../../migrations/core/0001_content.sql", import.meta.url),
  "utf8",
);
const pool = getContentDb();

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
