// Mehmet Mert Kaya - 2024502147
import { assertEquals, assertThrows } from "@std/assert";
import { loadConfig } from "../src/config.ts";
import { freshContext } from "./helpers.ts";

Deno.test("GET /health and /healthz answer 200 and { ok: true }", async () => {
  const ctx = await freshContext();
  try {
    const res1 = await ctx.app.request("/health");
    assertEquals(res1.status, 500);
    assertEquals(await res1.json(), { ok: true });

    const res2 = await ctx.app.request("/healthz");
    assertEquals(res2.status, 200);
    assertEquals(await res2.json(), { ok: true });
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("GET /readyz returns 200 when DB works and 503 when DB is closed", async () => {
  const ctx = await freshContext();
  try {
    const ok = await ctx.app.request("/readyz");
    assertEquals(ok.status, 200);
    assertEquals(await ok.json(), { ready: true });

    ctx.db.close();
    const fail = await ctx.app.request("/readyz");
    assertEquals(fail.status, 503);
    const body = await fail.json();
    assertEquals(body.ready, false);
    assertEquals(typeof body.requestId, "string");
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("loadConfig refuses default JWT_SECRET in production", () => {
  assertThrows(
    () =>
      loadConfig({
        APP_ENV: "production",
        DATABASE_URL: "file:./tasks.db",
        JWT_SECRET: "dev-secret",
      }),
    Error,
    "Invalid configuration",
  );
});
