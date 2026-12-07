import { readEnv } from "@arsvine/env";
import { Pool } from "pg";

const runtime = globalThis as typeof globalThis & {
  arsvineAuthDatabase?: Pool;
};

export function getAuthDatabase() {
  const url = readEnv("AUTH_DATABASE_URL");
  if (!url) return null;
  return (runtime.arsvineAuthDatabase ??= new Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 3000,
  }));
}

export async function probeAuthDatabase() {
  const pool = getAuthDatabase();
  if (!pool) throw new Error("Auth database is unavailable");
  await pool.query("SELECT 1");
}
