import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { AppConfig } from "../config";
import * as schema from "./schema";

export function createDatabase(config: AppConfig, options: { max?: number; prepare?: boolean; verifyTls?: boolean } = {}) {
  const client = postgres(config.DATABASE_URL, {
    ssl: config.DATABASE_SSL ? (options.verifyTls ? { rejectUnauthorized: true } : "require") : false,
    max: options.max ?? 10,
    ...(options.prepare === undefined ? {} : { prepare: options.prepare })
  });

  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDatabase>;
