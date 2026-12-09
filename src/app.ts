// Mehmet Mert Kaya - 2024502147
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { join } from "node:path";
import {
  type AppEnv,
  checkPassword,
  hashPassword,
  LoginRateLimiter,
  requireAuth,
  requireRole,
  signToken,
  verifyToken,
} from "./auth.ts";
import { type AppConfig, loadConfig } from "./config.ts";
import type { Db } from "./db.ts";
import { tasks, users } from "./schema.ts";
import {
  AdminUsersSchema,
  AttachmentResponseSchema,
  CredentialsSchema,
  ErrorSchema,
  IdParamSchema,
  LoginResponseSchema,
  OkSchema,
  ReadySchema,
  RegisterResponseSchema,
  SummarySchema,
  TaskBodySchema,
  TaskPageSchema,
  TaskQuerySchema,
  TaskSchema,
} from "./schemas.ts";

export type AppOptions = {
  config?: AppConfig;
  kv?: Deno.Kv;
  uploadsDir?: string;
  rateLimiter?: LoginRateLimiter;
  log?: (line: string) => void;
  onDbRead?: () => void;
  beforeWelcomeTask?: () => void;
};

const SWAGGER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Tasks API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: "/openapi.json",
      dom_id: "#swagger-ui",
      persistAuthorization: true,
    });
  </script>
</body>
</html>`;

/** Build the Hono + OpenAPI application around a database pool and optional test hooks. */
export function createApp(database: Db, options: AppOptions = {}) {
  const config = options.config ?? loadConfig();
  const uploadsDir = options.uploadsDir ?? "./uploads";
  const rateLimiter = options.rateLimiter ?? new LoginRateLimiter();
  const log = options.log ?? console.log;
  const wsClients = new Map<number, Set<WebSocket>>();

  let kvPromise: Promise<Deno.Kv> | null = options.kv
    ? Promise.resolve(options.kv)
    : null;

  function getKv(): Promise<Deno.Kv> {
    if (!kvPromise) {
      kvPromise = Deno.openKv();
    }
    return kvPromise;
  }

  function broadcastToUser(userId: number, payload: unknown) {
    const sockets = wsClients.get(userId);
    if (!sockets) return;
    const message = JSON.stringify(payload);
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(message);
      }
    }
  }

  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: "validation failed",
            issues: result.error.issues,
            requestId: c.get("requestId"),
          },
          400,
        );
      }
    },
  });

  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  // Bonus 10: request ID + structured JSON logging (never logs passwords or tokens).
  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const start = performance.now();
    await next();
    c.res.headers.set("x-request-id", requestId);
    const ms = Math.round(performance.now() - start);
    log(
      JSON.stringify({
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms,
      }),
    );
  });

  // Health and readiness routes.
  const healthRoute = createRoute({
    method: "get",
    path: "/health",
    responses: {
      200: {
        description: "Server is running",
        content: { "application/json": { schema: OkSchema } },
      },
    },
  });
  app.openapi(healthRoute, (c) => c.json({ ok: true }, 200));

  const healthzRoute = createRoute({
    method: "get",
    path: "/healthz",
    responses: {
      200: {
        description: "Liveness probe",
        content: { "application/json": { schema: OkSchema } },
      },
    },
  });
  app.openapi(healthzRoute, (c) => c.json({ ok: true }, 200));

  const readyzRoute = createRoute({
    method: "get",
    path: "/readyz",
    responses: {
      200: {
        description: "Database is reachable",
        content: { "application/json": { schema: ReadySchema } },
      },
      503: {
        description: "Database unavailable",
        content: { "application/json": { schema: ReadySchema } },
      },
    },
  });
  app.openapi(readyzRoute, async (c) => {
    try {
      await database.pool.use((conn) => conn.run(sql`SELECT 1`));
      return c.json({ ready: true }, 200);
    } catch {
      return c.json(
        { ready: false, error: "database unavailable", requestId: c.get("requestId") },
        503,
      );
    }
  });

  // Auth routes.
  const registerRoute = createRoute({
    method: "post",
    path: "/auth/register",
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      201: {
        description: "User created",
        content: { "application/json": { schema: RegisterResponseSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      409: {
        description: "Email already registered",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(registerRoute, async (c) => {
    const { email, password } = c.req.valid("json");
    const existing = await database.pool.use((conn) =>
      conn.select({ id: users.id }).from(users).where(eq(users.email, email))
    );
    if (existing.length > 0) {
      return c.json(
        { error: "email already exists", requestId: c.get("requestId") },
        409,
      );
    }

    const passwordHash = await hashPassword(password);
    const role = config.ADMIN_EMAIL &&
        email.toLowerCase() === config.ADMIN_EMAIL.toLowerCase()
      ? "admin"
      : "user";

    const created = await database.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ email, passwordHash, role })
        .returning({ id: users.id, email: users.email });
      options.beforeWelcomeTask?.();
      await tx.insert(tasks).values({
        userId: user.id,
        title: "Welcome!",
        status: "todo",
        priority: "medium",
      });
      return user;
    });

    return c.json({ id: created.id, email: created.email }, 201);
  });

  const loginRoute = createRoute({
    method: "post",
    path: "/auth/login",
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      200: {
        description: "JWT access token",
        content: { "application/json": { schema: LoginResponseSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Invalid credentials",
        content: { "application/json": { schema: ErrorSchema } },
      },
      429: {
        description: "Too many failed login attempts",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(loginRoute, async (c) => {
    const { email, password } = c.req.valid("json");
    const limitStatus = rateLimiter.check(email);
    if (limitStatus.blocked) {
      c.header("Retry-After", String(limitStatus.retryAfterSec));
      return c.json(
        { error: "too many failed login attempts", requestId: c.get("requestId") },
        429,
      );
    }

    const [user] = await database.pool.use((conn) =>
      conn.select().from(users).where(eq(users.email, email))
    );
    if (!user || !(await checkPassword(password, user.passwordHash))) {
      rateLimiter.recordFailure(email);
      return c.json(
        { error: "invalid email or password", requestId: c.get("requestId") },
        401,
      );
    }

    rateLimiter.clear(email);
    const token = await signToken(user.id, user.role, { secret: config.JWT_SECRET });
    return c.json({ token }, 200);
  });

  // WebSocket live updates (Bonus 13).
  app.get("/ws", async (c) => {
    const token = c.req.query("token") ?? "";
    const verified = await verifyToken(token, config.JWT_SECRET);
    if (!verified) {
      return c.json(
        { error: "unauthorized", requestId: c.get("requestId") },
        401,
      );
    }
    const { socket, response } = Deno.upgradeWebSocket(c.req.raw);
    socket.onopen = () => {
      let set = wsClients.get(verified.userId);
      if (!set) {
        set = new Set();
        wsClients.set(verified.userId, set);
      }
      set.add(socket);
    };
    const cleanup = () => {
      const set = wsClients.get(verified.userId);
      if (!set) return;
      set.delete(socket);
      if (set.size === 0) wsClients.delete(verified.userId);
    };
    socket.onclose = cleanup;
    socket.onerror = cleanup;
    return response;
  });

  // Protect all /api/* routes with JWT auth middleware.
  app.use("/api/*", requireAuth(config.JWT_SECRET));

  // Admin route (Bonus 9 RBAC).
  const adminUsersRoute = createRoute({
    method: "get",
    path: "/api/admin/users",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "List all users (admin only)",
        content: { "application/json": { schema: AdminUsersSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.use("/api/admin/*", requireRole("admin"));
  app.openapi(adminUsersRoute, async (c) => {
    const rows = await database.pool.use((conn) =>
      conn
        .select({
          id: users.id,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .orderBy(asc(users.id))
    );
    return c.json({ users: rows }, 200);
  });

  // Task summary route (Bonus 3: single GROUP BY query).
  const summaryRoute = createRoute({
    method: "get",
    path: "/api/me/summary",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "Task counts grouped by status",
        content: { "application/json": { schema: SummarySchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(summaryRoute, async (c) => {
    const userId = c.get("userId");
    const rows = await database.pool.use((conn) =>
      conn
        .select({ status: tasks.status, n: count() })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .groupBy(tasks.status)
    );
    const summary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
    for (const row of rows) {
      summary[row.status] = Number(row.n);
      summary.total += Number(row.n);
    }
    return c.json(summary, 200);
  });

  // List tasks with pagination and optional status filtering.
  const listTasksRoute = createRoute({
    method: "get",
    path: "/api/tasks",
    security: [{ Bearer: [] }],
    request: { query: TaskQuerySchema },
    responses: {
      200: {
        description: "Paginated task list",
        content: { "application/json": { schema: TaskPageSchema } },
      },
      400: {
        description: "Invalid query parameters",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(listTasksRoute, async (c) => {
    const userId = c.get("userId");
    const { page, limit, status } = c.req.valid("query");
    const whereClause = and(
      eq(tasks.userId, userId),
      isNull(tasks.deletedAt),
      status ? eq(tasks.status, status) : undefined,
    );

    const [items, totalRows] = await database.pool.use((conn) =>
      Promise.all([
        conn
          .select()
          .from(tasks)
          .where(whereClause)
          .orderBy(asc(tasks.id))
          .limit(limit)
          .offset((page - 1) * limit),
        conn.select({ total: count() }).from(tasks).where(whereClause),
      ])
    );

    return c.json(
      { items, page, limit, total: Number(totalRows[0]?.total ?? 0) },
      200,
    );
  });

  // Create task.
  const createTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks",
    security: [{ Bearer: [] }],
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: TaskBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Task created",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(createTaskRoute, async (c) => {
    const userId = c.get("userId");
    const body = c.req.valid("json");
    const [created] = await database.pool.use((conn) =>
      conn
        .insert(tasks)
        .values({
          userId,
          title: body.title,
          status: body.status,
          priority: body.priority,
          dueDate: body.dueDate ?? null,
        })
        .returning()
    );
    broadcastToUser(userId, { type: "created", task: created });
    return c.json(created, 201);
  });

  // Get single task (with Deno KV cache, 60s TTL).
  const getTaskRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task found",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(getTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const kv = await getKv();
    const cacheKey = ["task", userId, id];
    const cached = await kv.get<typeof tasks.$inferSelect>(cacheKey);
    if (cached.value) {
      return c.json(cached.value, 200);
    }

    options.onDbRead?.();
    const [task] = await database.pool.use((conn) =>
      conn
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    );
    if (!task) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    await kv.set(cacheKey, task, { expireIn: 60_000 });
    return c.json(task, 200);
  });

  // Update task.
  const updateTaskRoute = createRoute({
    method: "put",
    path: "/api/tasks/{id}",
    security: [{ Bearer: [] }],
    request: {
      params: IdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: TaskBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Task updated",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(updateTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const [updated] = await database.pool.use((conn) =>
      conn
        .update(tasks)
        .set({
          title: body.title,
          status: body.status,
          priority: body.priority,
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate } : {}),
        })
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .returning()
    );
    if (!updated) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const kv = await getKv();
    await kv.delete(["task", userId, id]);
    broadcastToUser(userId, { type: "updated", task: updated });
    return c.json(updated, 200);
  });

  // Soft delete task (Bonus 2).
  const deleteTaskRoute = createRoute({
    method: "delete",
    path: "/api/tasks/{id}",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task soft-deleted",
        content: { "application/json": { schema: OkSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(deleteTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const nowSec = Math.floor(Date.now() / 1000);
    const [deleted] = await database.pool.use((conn) =>
      conn
        .update(tasks)
        .set({ deletedAt: nowSec })
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .returning()
    );
    if (!deleted) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const kv = await getKv();
    await kv.delete(["task", userId, id]);
    broadcastToUser(userId, { type: "deleted", task: deleted });
    return c.json({ ok: true }, 200);
  });

  // Restore soft-deleted task (Bonus 2).
  const restoreTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/restore",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task restored",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Deleted task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(restoreTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const [restored] = await database.pool.use((conn) =>
      conn
        .update(tasks)
        .set({ deletedAt: null })
        .where(
          and(eq(tasks.id, id), eq(tasks.userId, userId), isNotNull(tasks.deletedAt)),
        )
        .returning()
    );
    if (!restored) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const kv = await getKv();
    await kv.delete(["task", userId, id]);
    broadcastToUser(userId, { type: "restored", task: restored });
    return c.json(restored, 200);
  });

  // File upload and download (Bonus 12).
  const uploadAttachmentRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/attachment",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Attachment uploaded",
        content: { "application/json": { schema: AttachmentResponseSchema } },
      },
      400: {
        description: "Missing file",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      413: {
        description: "File too large",
        content: { "application/json": { schema: ErrorSchema } },
      },
      415: {
        description: "Unsupported media type",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(uploadAttachmentRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const [task] = await database.pool.use((conn) =>
      conn
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    );
    if (!task) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const body = await c.req.parseBody();
    const file = body["file"];
    if (!(file instanceof File)) {
      return c.json({ error: "file required", requestId: c.get("requestId") }, 400);
    }
    if (file.size > 1_000_000) {
      return c.json({ error: "too large", requestId: c.get("requestId") }, 413);
    }
    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      return c.json({ error: "type not allowed", requestId: c.get("requestId") }, 415);
    }

    const ext = file.type === "image/png" ? "png" : "jpg";
    const filename = `${crypto.randomUUID()}.${ext}`;
    await Deno.mkdir(uploadsDir, { recursive: true });
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(join(uploadsDir, filename), bytes);

    await database.pool.use((conn) =>
      conn
        .update(tasks)
        .set({ attachment: filename })
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId)))
    );
    const kv = await getKv();
    await kv.delete(["task", userId, id]);

    return c.json({ attachment: filename }, 200);
  });

  const downloadAttachmentRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}/attachment",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: { description: "Attachment binary" },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task or attachment not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(downloadAttachmentRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const [task] = await database.pool.use((conn) =>
      conn
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    );
    if (!task || !task.attachment) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    try {
      const bytes = await Deno.readFile(join(uploadsDir, task.attachment));
      const contentType = task.attachment.endsWith(".png") ? "image/png" : "image/jpeg";
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": contentType },
      });
    } catch {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
  });

  // OpenAPI JSON and Swagger UI docs page (Bonus 8).
  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: { title: "Tasks API", version: "1.0.0" },
  });
  app.get("/docs", (c) => c.html(SWAGGER_HTML));

  // Global 404 and error handlers (R5 + Bonus 10).
  app.notFound((c) =>
    c.json({ error: "not found", requestId: c.get("requestId") }, 404)
  );

  app.onError((err, c) => {
    const requestId = c.get("requestId");
    if (err instanceof HTTPException) {
      return c.json({ error: err.message || "bad request", requestId }, err.status);
    }
    console.error(err);
    return c.json({ error: "internal error", requestId }, 500);
  });

  return app;
}
