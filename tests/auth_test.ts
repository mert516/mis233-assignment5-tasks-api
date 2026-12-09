// Mehmet Mert Kaya - 2024502147
import { assertEquals, assertExists } from "@std/assert";
import { count } from "drizzle-orm";
import { signToken } from "../src/auth.ts";
import { users } from "../src/schema.ts";
import { freshContext, registerAndLogin } from "./helpers.ts";

Deno.test("register works (201) without passwordHash and duplicate email is 409", async () => {
  const ctx = await freshContext();
  try {
    const res1 = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "secret123" }),
    });
    assertEquals(res1.status, 201);
    const body1 = await res1.json();
    assertEquals(body1.email, "alice@example.com");
    assertEquals(body1.passwordHash, undefined);

    const res2 = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "secret123" }),
    });
    assertEquals(res2.status, 409);
    const body2 = await res2.json();
    assertExists(body2.error);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("register bad body returns 400 with validation shape", async () => {
  const ctx = await freshContext();
  try {
    const res = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", password: "123" }),
    });
    assertEquals(res.status, 400);
    const body = await res.json();
    assertEquals(body.error, "validation failed");
    assertEquals(Array.isArray(body.issues), true);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("register transaction rolls back user if welcome task insert throws", async () => {
  const ctx = await freshContext({
    beforeWelcomeTask: () => {
      throw new Error("simulated welcome task failure");
    },
  });
  try {
    const res = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rollback@example.com", password: "secret123" }),
    });
    assertEquals(res.status, 500);
    const [{ total }] = await ctx.db.db.select({ total: count() }).from(users);
    assertEquals(Number(total), 0);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("login returns JWT and wrong email/password return same 401 message", async () => {
  const ctx = await freshContext();
  try {
    await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "secret123" }),
    });

    const ok = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "secret123" }),
    });
    assertEquals(ok.status, 200);
    const okBody = await ok.json();
    assertExists(okBody.token);

    const badPass = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "wrongpass" }),
    });
    const badEmail = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "secret123" }),
    });
    assertEquals(badPass.status, 401);
    assertEquals(badEmail.status, 401);
    assertEquals((await badPass.json()).error, (await badEmail.json()).error);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("JWT rejects tampered, expired, and differently signed tokens with 401", async () => {
  const ctx = await freshContext();
  try {
    const { id, token } = await registerAndLogin(ctx.app, "jwt@example.com");
    const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    const expired = await signToken(id, "user", {
      secret: "test-jwt-secret-key",
      expiresIn: -10,
    });
    const otherSecret = await signToken(id, "user", {
      secret: "completely-different-secret",
    });

    for (const bad of [tampered, expired, otherSecret]) {
      const res = await ctx.app.request("/api/tasks", {
        headers: { authorization: `Bearer ${bad}` },
      });
      assertEquals(res.status, 401);
    }
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("login rate limiter returns 429 with Retry-After after 5 failures", async () => {
  const ctx = await freshContext();
  try {
    await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rate@example.com", password: "secret123" }),
    });

    for (let i = 0; i < 5; i++) {
      const fail = await ctx.app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "rate@example.com", password: "wrongpass" }),
      });
      assertEquals(fail.status, 401);
    }

    const blocked = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rate@example.com", password: "secret123" }),
    });
    assertEquals(blocked.status, 429);
    assertExists(blocked.headers.get("retry-after"));
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("RBAC admin route enforces 401 unauthenticated, 403 user, 200 admin", async () => {
  const ctx = await freshContext();
  try {
    const noToken = await ctx.app.request("/api/admin/users");
    assertEquals(noToken.status, 401);

    const normal = await registerAndLogin(ctx.app, "normal@example.com");
    const forbidden = await ctx.app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${normal.token}` },
    });
    assertEquals(forbidden.status, 403);

    const admin = await registerAndLogin(ctx.app, "admin@example.com");
    const ok = await ctx.app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assertEquals(ok.status, 200);
    const body = await ok.json();
    assertEquals(body.users.length, 2);
  } finally {
    await ctx.cleanup();
  }
});
