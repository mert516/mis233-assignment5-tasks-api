// Mehmet Mert Kaya - 2024502147
import { assertEquals, assertExists } from "@std/assert";
import { purgeOldDone } from "../src/jobs.ts";
import { Pool } from "../src/pool.ts";
import { tasks } from "../src/schema.ts";
import { freshContext, registerAndLogin } from "./helpers.ts";

Deno.test("missing token on /api/tasks returns 401", async () => {
  const ctx = await freshContext();
  try {
    const res = await ctx.app.request("/api/tasks");
    assertEquals(res.status, 401);
    const body = await res.json();
    assertEquals(body.error, "unauthorized");
    assertExists(body.requestId);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("create, list, update, and ownership isolation (404 for other user)", async () => {
  const ctx = await freshContext();
  try {
    const userA = await registerAndLogin(ctx.app, "usera@example.com");
    const userB = await registerAndLogin(ctx.app, "userb@example.com");

    const createRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        title: "Write API tests",
        priority: "high",
        dueDate: "2026-12-31",
      }),
    });
    assertEquals(createRes.status, 201);
    const created = await createRes.json();
    assertEquals(created.title, "Write API tests");
    assertEquals(created.status, "todo");
    assertEquals(created.dueDate, "2026-12-31");

    const getB = await ctx.app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(getB.status, 404);

    const putB = await ctx.app.request(`/api/tasks/${created.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userB.token}`,
      },
      body: JSON.stringify({ title: "Hijacked", status: "done" }),
    });
    assertEquals(putB.status, 404);

    const delB = await ctx.app.request(`/api/tasks/${created.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(delB.status, 404);

    const putA = await ctx.app.request(`/api/tasks/${created.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ title: "Write API tests", status: "in-progress" }),
    });
    assertEquals(putA.status, 200);
    assertEquals((await putA.json()).status, "in-progress");
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("invalid task status and bad pagination query return 400", async () => {
  const ctx = await freshContext();
  try {
    const user = await registerAndLogin(ctx.app, "val@example.com");

    const badStatus = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ title: "Bad task", status: "archived" }),
    });
    assertEquals(badStatus.status, 400);
    assertEquals((await badStatus.json()).error, "validation failed");

    const badQuery = await ctx.app.request("/api/tasks?page=abc&limit=1000", {
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(badQuery.status, 400);
    assertEquals((await badQuery.json()).error, "validation failed");
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("pagination and status filtering return correct page and total", async () => {
  const ctx = await freshContext();
  try {
    const user = await registerAndLogin(ctx.app, "page@example.com");
    for (const title of ["Done 1", "Done 2", "Done 3"]) {
      await ctx.app.request("/api/tasks", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({ title, status: "done" }),
      });
    }

    const res = await ctx.app.request("/api/tasks?status=done&page=2&limit=2", {
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.page, 2);
    assertEquals(body.limit, 2);
    assertEquals(body.total, 3);
    assertEquals(body.items.length, 1);
    assertEquals(body.items[0].title, "Done 3");
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("soft delete hides task and POST /restore brings it back", async () => {
  const ctx = await freshContext();
  try {
    const user = await registerAndLogin(ctx.app, "soft@example.com");
    const createRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ title: "Temporary task" }),
    });
    const created = await createRes.json();

    const restoreBeforeDelete = await ctx.app.request(
      `/api/tasks/${created.id}/restore`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${user.token}` },
      },
    );
    assertEquals(restoreBeforeDelete.status, 404);

    const del = await ctx.app.request(`/api/tasks/${created.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(del.status, 200);

    const getDeleted = await ctx.app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(getDeleted.status, 404);

    const restore = await ctx.app.request(`/api/tasks/${created.id}/restore`, {
      method: "POST",
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(restore.status, 200);
    assertEquals((await restore.json()).deletedAt, null);

    const getAgain = await ctx.app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(getAgain.status, 200);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("GET /api/me/summary returns grouped counts per status", async () => {
  const ctx = await freshContext();
  try {
    const user = await registerAndLogin(ctx.app, "sum@example.com");
    for (
      const item of [
        { title: "T1", status: "in-progress" },
        { title: "T2", status: "done" },
        { title: "T3", status: "done" },
      ]
    ) {
      await ctx.app.request("/api/tasks", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify(item),
      });
    }

    const res = await ctx.app.request("/api/me/summary", {
      headers: { authorization: `Bearer ${user.token}` },
    });
    assertEquals(res.status, 200);
    // Welcome! task counts as 1 "todo".
    assertEquals(await res.json(), {
      todo: 1,
      "in-progress": 1,
      done: 2,
      total: 4,
    });
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Pool bounds 20 concurrent jobs to at most 3 running at once", async () => {
  const pool = new Pool([1, 2, 3]);
  let active = 0;
  let peak = 0;
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, idx) =>
      pool.use(async (conn) => {
        active++;
        if (active > peak) peak = active;
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return conn + idx;
      })),
  );
  assertEquals(peak <= 3, true);
  assertEquals(peak, 3);
  assertEquals(results.length, 20);
});

Deno.test("OpenAPI JSON and Swagger UI docs include routes and Bearer scheme", async () => {
  const ctx = await freshContext();
  try {
    const specRes = await ctx.app.request("/openapi.json");
    assertEquals(specRes.status, 200);
    const spec = await specRes.json();
    assertExists(spec.paths["/api/tasks"]);
    assertExists(spec.paths["/api/tasks/{id}"]);
    assertExists(spec.components.securitySchemes.Bearer);
    assertExists(spec.paths["/api/tasks/{id}"].get.responses["401"]);
    assertExists(spec.paths["/api/tasks/{id}"].get.responses["404"]);

    const docsRes = await ctx.app.request("/docs");
    assertEquals(docsRes.status, 200);
    const html = await docsRes.text();
    assertEquals(html.includes("/openapi.json"), true);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("logging emits x-request-id, includes requestId in 404, and omits secrets", async () => {
  const ctx = await freshContext();
  try {
    await registerAndLogin(ctx.app, "log@example.com", "supersecret99");
    const miss = await ctx.app.request("/unknown-route");
    assertEquals(miss.status, 404);
    const reqId = miss.headers.get("x-request-id");
    assertExists(reqId);
    const body = await miss.json();
    assertEquals(body.requestId, reqId);

    const joinedLogs = ctx.logs.join("\n");
    assertEquals(joinedLogs.includes("supersecret99"), false);
    const lastLog = JSON.parse(ctx.logs[ctx.logs.length - 1]);
    assertEquals(lastLog.requestId, reqId);
    assertEquals(lastLog.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("file upload validates missing/size/type and serves image to owner only", async () => {
  const ctx = await freshContext();
  try {
    const userA = await registerAndLogin(ctx.app, "upA@example.com");
    const userB = await registerAndLogin(ctx.app, "upB@example.com");
    const taskRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ title: "With image" }),
    });
    const task = await taskRes.json();

    // Missing file -> 400
    const emptyForm = new FormData();
    const res400 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: emptyForm,
    });
    assertEquals(res400.status, 400);

    // Too large -> 413
    const bigForm = new FormData();
    bigForm.set(
      "file",
      new File([new Uint8Array(1_000_001)], "big.png", { type: "image/png" }),
    );
    const res413 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: bigForm,
    });
    assertEquals(res413.status, 413);

    // Wrong type -> 415
    const badTypeForm = new FormData();
    badTypeForm.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
    const res415 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: badTypeForm,
    });
    assertEquals(res415.status, 415);

    // Valid PNG -> 200 and download works
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const okForm = new FormData();
    okForm.set("file", new File([pngBytes], "a.png", { type: "image/png" }));
    const okUp = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: okForm,
    });
    assertEquals(okUp.status, 200);

    const dlA = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(dlA.status, 200);
    assertEquals(dlA.headers.get("content-type"), "image/png");
    assertEquals(new Uint8Array(await dlA.arrayBuffer()), pngBytes);

    const dlB = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(dlB.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Deno KV caches GET /api/tasks/:id, isolates by userId, and invalidates on PUT", async () => {
  let dbReads = 0;
  const ctx = await freshContext({
    onDbRead: () => {
      dbReads++;
    },
  });
  try {
    const userA = await registerAndLogin(ctx.app, "kvA@example.com");
    const userB = await registerAndLogin(ctx.app, "kvB@example.com");

    const createRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ title: "Cached v1" }),
    });
    const task = await createRes.json();

    // First read -> cache miss -> 1 DB read
    const g1 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(g1.status, 200);
    assertEquals(dbReads, 1);

    // Second read -> cache hit -> still 1 DB read
    const g2 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(g2.status, 200);
    assertEquals(dbReads, 1);

    // User B cannot get User A's cached task
    const gB = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(gB.status, 404);

    // Update invalidates cache -> next read sees updated title
    await ctx.app.request(`/api/tasks/${task.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ title: "Cached v2", status: "done" }),
    });
    const g3 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(g3.status, 200);
    assertEquals((await g3.json()).title, "Cached v2");
    assertEquals(dbReads, 3); // 1 for userA initial + 1 for userB miss + 1 after invalidation
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("purgeOldDone deletes only done tasks older than N days and is idempotent", async () => {
  const ctx = await freshContext();
  try {
    const user = await registerAndLogin(ctx.app, "cron@example.com");
    const nowSec = Math.floor(Date.now() / 1000);
    const fortyDaysAgo = nowSec - 40 * 24 * 60 * 60;

    await ctx.db.db.insert(tasks).values([
      { userId: user.id, title: "Old done", status: "done", createdAt: fortyDaysAgo },
      { userId: user.id, title: "Old todo", status: "todo", createdAt: fortyDaysAgo },
      { userId: user.id, title: "Fresh done", status: "done", createdAt: nowSec },
    ]);

    const removed1 = await purgeOldDone(ctx.db, 30);
    assertEquals(removed1, 1);

    const removed2 = await purgeOldDone(ctx.db, 30);
    assertEquals(removed2, 0);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("WebSocket rejects bad token with 401 and pushes live updates to authenticated user", async () => {
  const ctx = await freshContext();
  const ac = new AbortController();
  try {
    const badWs = await ctx.app.request("/ws?token=invalid");
    assertEquals(badWs.status, 401);

    const user = await registerAndLogin(ctx.app, "ws@example.com");
    let assignedPort = 0;
    const server = Deno.serve(
      { port: 0, signal: ac.signal, onListen: ({ port }) => (assignedPort = port) },
      ctx.app.fetch,
    );

    const ws = new WebSocket(`ws://127.0.0.1:${assignedPort}/ws?token=${user.token}`);
    const received = new Promise<string>((resolve) => {
      ws.onmessage = (ev) => resolve(String(ev.data));
    });
    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });

    await fetch(`http://127.0.0.1:${assignedPort}/api/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ title: "Live task" }),
    });

    const msg = JSON.parse(await received);
    assertEquals(msg.type, "created");
    assertEquals(msg.task.title, "Live task");

    ws.close();
    ac.abort();
    await server.finished;
  } finally {
    await ctx.cleanup();
  }
});
