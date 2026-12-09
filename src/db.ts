// Mehmet Mert Kaya - 2024502147
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate as drizzleMigrate } from "drizzle-orm/libsql/migrator";
import { Pool } from "./pool.ts";
import * as schema from "./schema.ts";

export type DrizzleDb = LibSQLDatabase<typeof schema>;

export type DbOptions = {
  authToken?: string;
  poolSize?: number;
  logger?: boolean;
};

export type Db = {
  db: DrizzleDb;
  client: Client;
  pool: Pool<DrizzleDb>;
  clients: Client[];
  isLocalFile: boolean;
  close: () => void;
};

/** Open a database connection pool. Local SQLite files default to 3 pooled clients. */
export function createDb(url: string, options: DbOptions = {}): Db {
  const isLocalFile = url.startsWith("file:") && url !== "file::memory:";
  const count = isLocalFile ? (options.poolSize ?? 3) : 1;
  const clients: Client[] = [];
  const instances: DrizzleDb[] = [];

  for (let i = 0; i < count; i++) {
    const client = createClient({
      url,
      ...(options.authToken ? { authToken: options.authToken } : {}),
    });
    clients.push(client);
    instances.push(
      drizzle(client, { schema, ...(options.logger ? { logger: true } : {}) }),
    );
  }

  return {
    db: instances[0],
    client: clients[0],
    pool: new Pool(instances),
    clients,
    isLocalFile,
    close: () => {
      for (const c of clients) c.close();
    },
  };
}

/** Configure WAL + busy timeout for local SQLite files and run Drizzle Kit migrations. */
export async function migrate(database: Db): Promise<void> {
  if (database.isLocalFile) {
    for (const c of database.clients) {
      await c.execute("PRAGMA journal_mode=WAL");
      await c.execute("PRAGMA busy_timeout=5000");
    }
  }
  await drizzleMigrate(database.db, { migrationsFolder: "./drizzle" });
}
