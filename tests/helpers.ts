// Mehmet Mert Kaya - 2024502147
import { type AppOptions, createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, type Db, migrate } from "../src/db.ts";

export type TestContext = {
  app: ReturnType<typeof createApp>;
  db: Db;
  kv: Deno.Kv;
  uploadsDir: string;
  logs: string[];
  cleanup: () => Promise<void>;
};

/** Create an isolated app + temp SQLite DB + in-memory KV + temp uploads dir for tests. */
export async function freshContext(options: AppOptions = {}): Promise<TestContext> {
  const file = await Deno.makeTempFile({ suffix: ".db" });
  const uploadsDir = await Deno.makeTempDir();
  const kv = options.kv ?? (await Deno.openKv(":memory:"));
  const db = createDb(`file:${file}`);
  await migrate(db);

  const logs: string[] = [];
  const config = options.config ??
    loadConfig({
      APP_ENV: "test",
      DATABASE_URL: `file:${file}`,
      JWT_SECRET: "test-jwt-secret-key",
      ADMIN_EMAIL: "admin@example.com",
    });

  const app = createApp(db, {
    config,
    kv,
    uploadsDir,
    log: options.log ?? ((line) => logs.push(line)),
    ...options,
  });

  const cleanup = async () => {
    kv.close();
    db.close();
    await Deno.remove(uploadsDir, { recursive: true }).catch(() => {});
    for (const path of [file, `${file}-wal`, `${file}-shm`]) {
      await Deno.remove(path).catch(() => {});
    }
  };

  return { app, db, kv, uploadsDir, logs, cleanup };
}

/** Convenience wrapper matching starter tests (`const app = await freshApp()`). */
export async function freshApp(options: AppOptions = {}) {
  const ctx = await freshContext(options);
  return ctx.app;
}

/** Register and log in a user, returning `{ id, email, token }`. */
export async function registerAndLogin(
  app: ReturnType<typeof createApp>,
  email: string,
  password = "secret123",
): Promise<{ id: number; email: string; token: string }> {
  const reg = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const user = await reg.json();
  const login = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const { token } = await login.json();
  return { id: user.id, email: user.email, token };
}
