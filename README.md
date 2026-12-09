# Tasks API: Mehmet Mert Kaya, 2024502147

## Run it

```sh
cp .env.example .env
deno task dev        # API on http://localhost:8000 (with KV and cron flags)
deno task test       # all 23 tests
deno task check      # type-check src, tests, and scripts
deno fmt --check     # verify formatting
deno lint            # lint src, tests, and scripts
```

## Try it in a browser (given, not graded)

`ui/` is a small React page that calls the API (log in, register, add, advance, and delete
tasks). Start the API first, then in a second terminal:

```sh
deno task ui:install   # once
deno task ui:dev       # UI on http://localhost:5173
```

## Design decisions (R8)

- **Schema (`src/schema.ts` + `drizzle/`):** Three SQLite tables (`users`, `sessions`,
  `tasks`) managed through Drizzle Kit migrations. `tasks` links to `users.id`, uses SQL
  `strftime('%s','now')` for `created_at` so each row gets its insert timestamp rather
  than server startup time, restricts `status` (`todo`, `in-progress`, `done`) and
  `priority` (`low`, `medium`, `high`), and adds `due_date`, `attachment`, `deleted_at`,
  and a composite index `idx_tasks_user_status`.
- **Ownership returns 404 instead of 403:** Every task query filters by
  `and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt))`. Returning
  `404` for another user's task prevents leaking whether a given task ID exists.
- **Validation and uniform error shape (`src/schemas.ts`, `src/app.ts`):** All request
  bodies, path parameters, and query strings use `@hono/zod-openapi` schemas and a single
  `defaultHook` returning `{ error, issues?, requestId }`, matching `app.notFound` (404)
  and `app.onError` (400/500).
- **Same 401 message on login:** Both unknown emails and wrong passwords return
  `401 { error: "invalid email or password" }` so attackers cannot enumerate registered
  emails.
- **SQL-injection safety:** All queries use Drizzle's query builders (`eq`, `and`,
  `isNull`, `count`) and parameterized bindings rather than string concatenation.

## API with curl (R8)

Real outputs captured against a running local server:

### `GET /health`

```sh
curl -s http://localhost:8000/health
# {"ok":true}
```

### `POST /auth/register`

```sh
curl -s -X POST http://localhost:8000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"mert@example.com","password":"secret123"}'
# {"id":1,"email":"mert@example.com"}
```

### `POST /auth/login`

```sh
curl -s -X POST http://localhost:8000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"mert@example.com","password":"secret123"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoidXNlciIsInN1YiI6IjEiLCJleHAiOjE3OTY4NDE1Mjh9.xZktiTPTkxuqDl5I3EmqSCicanK9EiaGwPfikVr7PBU"}
```

### `POST /api/tasks`

```sh
curl -s -X POST http://localhost:8000/api/tasks \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Finish Assignment 5","priority":"high","dueDate":"2026-12-20"}'
# {"id":2,"userId":1,"title":"Finish Assignment 5","status":"todo","priority":"high","dueDate":"2026-12-20","attachment":null,"deletedAt":null,"createdAt":1796837928}
```

### `GET /api/tasks`

```sh
curl -s "http://localhost:8000/api/tasks?page=1&limit=10" \
  -H "Authorization: Bearer $TOKEN"
# {"items":[{"id":1,"userId":1,"title":"Welcome!","status":"todo","priority":"medium","dueDate":null,"attachment":null,"deletedAt":null,"createdAt":1796837928},{"id":2,"userId":1,"title":"Finish Assignment 5","status":"todo","priority":"high","dueDate":"2026-12-20","attachment":null,"deletedAt":null,"createdAt":1796837928}],"page":1,"limit":10,"total":2}
```

### `GET /api/tasks/:id`

```sh
curl -s http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Finish Assignment 5","status":"todo","priority":"high","dueDate":"2026-12-20","attachment":null,"deletedAt":null,"createdAt":1796837928}
```

### `PUT /api/tasks/:id`

```sh
curl -s -X PUT http://localhost:8000/api/tasks/2 \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Finish Assignment 5","status":"done","priority":"high"}'
# {"id":2,"userId":1,"title":"Finish Assignment 5","status":"done","priority":"high","dueDate":"2026-12-20","attachment":null,"deletedAt":null,"createdAt":1796837928}
```

### `DELETE /api/tasks/:id`

```sh
curl -s -X DELETE http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"ok":true}
```

### `POST /api/tasks/:id/restore` (Bonus 2)

```sh
curl -s -X POST http://localhost:8000/api/tasks/2/restore \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Finish Assignment 5","status":"done","priority":"high","dueDate":"2026-12-20","attachment":null,"deletedAt":null,"createdAt":1796837928}
```

### `GET /api/me/summary` (Bonus 3)

```sh
curl -s http://localhost:8000/api/me/summary \
  -H "Authorization: Bearer $TOKEN"
# {"todo":1,"in-progress":0,"done":1,"total":2}
```

## My own log (R8)

1. **Lockfile version mismatch on Deno 2.0.0:**
   - Error:
     `error: Failed reading lockfile at '.../deno.lock' Caused by: Unsupported lockfile version '5'. Try upgrading Deno or recreating the lockfile`
   - Fix: Upgraded Deno from `2.0.0` to `2.9.9` via `deno upgrade`, after which
     `deno task test` and `deno task check` read `deno.lock` cleanly.
2. **JSX lint rule on the starter UI:**
   - Error:
     `error[jsx-button-has-type]: button elements must have a type attribute --> ui/src/App.tsx:126:14`
   - Fix: Added `"lint": { "exclude": ["ui"] }` in `deno.json` so the unedited starter UI
     does not block `deno lint`.
3. **`seed.ts` validation order with `APP_ENV=production`:**
   - Error:
     `Error: Invalid configuration: JWT_SECRET: JWT_SECRET must be at least 16 characters and cannot be dev-secret or change-me in production`
     appeared before the explicit production guard when running
     `APP_ENV=production deno task seed`.
   - Fix: Checked `Deno.env.get("APP_ENV") === "production"` at the very top of
     `scripts/seed.ts` before calling `loadConfig()`, so it immediately prints
     `Refusing to run seed script in production!`.
4. **Drizzle Kit warning about `nodeModulesDir`:**
   - Message:
     `Ignored build scripts for packages: npm:fsevents@2.3.3 — Lifecycle scripts are only supported when using a node_modules directory.`
   - Observation: `drizzle-kit generate` only needed pure JS/SQL generation and succeeded
     without `fsevents`, producing both SQL migrations in `drizzle/`.
5. **Transaction rollback test with `freshApp`:**
   - Note: Using a temporary file database (`Deno.makeTempFile({ suffix: ".db" })`)
     instead of `:memory:` prevented libSQL from losing tables across transaction
     rollbacks, verified by the rollback test in `tests/auth_test.ts`.

---

## Bonus 1: Migrations with Drizzle Kit

Added `drizzle-kit` and `drizzle-orm/libsql/migrator` to `deno.json` and configured
`drizzle.config.ts`. First generated `drizzle/0000_amusing_weapon_omega.sql` for the base
`users`, `sessions`, and `tasks` tables, then added a nullable `dueDate` column to `tasks`
in `src/schema.ts` and ran `deno task db:generate` again to produce
`drizzle/0001_lazy_thunderbird.sql`:

```sql
ALTER TABLE `tasks` ADD `due_date` text;
```

Startup `migrate()` in `src/db.ts` executes
`drizzleMigrate(database.db, { migrationsFolder: "./drizzle" })`.

## Bonus 2: Soft delete, restore and a transaction

- `tasks.deletedAt` is set to the current Unix timestamp on `DELETE /api/tasks/:id`;
  list/get/update queries filter with `isNull(tasks.deletedAt)`.
- `POST /api/tasks/:id/restore` clears `deletedAt` (`404` if not soft-deleted).
- `POST /auth/register` inserts the user and their `"Welcome!"` task inside
  `database.db.transaction(async (tx) => { ... })`. Covered by tests in
  `tests/tasks_test.ts` and `tests/auth_test.ts` (including simulated rollback).

## Bonus 3: Joins and the N+1 problem

Added `GET /api/me/summary` using one `GROUP BY status` query
(`scripts/n_plus_one_demo.ts` compares naive vs grouped):

- **Naive query count:** `4` queries (1 to fetch tasks + 3 per-status count queries; grows
  linearly if iterated per item/group).
- **Grouped query count:** `1` query:

```sql
select "status", count(*) from "tasks" where ("tasks"."user_id" = ? and "tasks"."deleted_at" is null) group by "tasks"."status"
```

The single `GROUP BY` query stays constant at 1 database round-trip regardless of how many
tasks exist.

## Bonus 4: Indexes and EXPLAIN

Added `index("idx_tasks_user_status").on(table.userId, table.status)` in `src/schema.ts`
and benchmarked 20,000 rows across 20 users with `scripts/explain_bench.ts`:

```text
PLAN BEFORE: [ "SCAN tasks" ]
50 QUERIES BEFORE (ms): 57
PLAN AFTER: [
  "SEARCH tasks USING INDEX idx_tasks_user_status (user_id=? AND status=?)"
]
50 QUERIES AFTER (ms): 40.27
```

An index speeds up filtered reads by avoiding a full table scan, at the cost of extra disk
space and slightly slower `INSERT`/`UPDATE`/`DELETE` operations because SQLite must update
the index tree on writes.

## Bonus 5: Seed data

Created `scripts/seed.ts` (`deno task seed`), which refuses `APP_ENV=production` and
inserts two demo users (`demo@example.com` with role `user`, `admin@example.com` with role
`admin`, password `password123`) plus 20 tasks idempotently (`insertedTasks: 20` on first
run, `insertedTasks: 0` on second run).

## Bonus 6: A connection pool (Postgres or SQLite)

Implemented **Option B (SQLite)** in `src/pool.ts` (`Pool<T>` with `acquire`, `release`,
`use`) and `src/db.ts` (`poolSize = 3` clients per local SQLite file with
`PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=5000`).

- **Pool size chosen:** `3` connections so a few concurrent readers do not queue behind
  one client.
- **When all connections are busy:** `acquire()` queues callers in `#waiting` FIFO and
  `release()` hands the freed client straight to the next waiter.
- **Why SQLite gains less than Postgres:** SQLite allows only one writer at a time per
  file even in WAL mode, whereas Postgres executes many concurrent readers and writers
  across separate server processes. Tested in `tests/tasks_test.ts` with 20 concurrent
  jobs peaking at 3 active workers.

## Bonus 7: JWT instead of sessions

Replaced database session lookups with HS256 JWTs via `jose` (`signToken` and
`verifyToken` in `src/auth.ts`, `sub` = user id, `role` claim, 1h expiration).

- **Trade-off:** JWTs eliminate a database lookup on every `/api/*` request and work
  across stateless servers, but unlike deleting a row from `sessions`, a leaked JWT cannot
  be revoked before its expiration without an extra blocklist. Tested with tampered,
  expired, and wrongly signed tokens in `tests/auth_test.ts`.

## Bonus 8: OpenAPI and a docs page

Built the app with `OpenAPIHono` and `createRoute` (`src/app.ts`), registered the `Bearer`
security scheme, documented 400/401/403/404/409/413/415 responses, served `/openapi.json`,
and added Swagger UI at `GET /docs`. Verified in `tests/tasks_test.ts`.

## Bonus 9: Roles (RBAC)

Added `role` (`"user" | "admin"`) to `users`, embedded it in the JWT claim, implemented
`requireRole(...roles)` in `src/auth.ts`, and added `GET /api/admin/users`. Setting
`ADMIN_EMAIL` assigns `"admin"` at registration.

- **401 vs 403:** `401 Unauthorized` means the caller is not authenticated (missing,
  invalid, or expired token), whereas `403 Forbidden` means the caller is authenticated
  with a valid token, but their role lacks permission for the route.

## Bonus 10: Logging and request ids

Middleware on `"*"` creates a `crypto.randomUUID()` `requestId`, sets the `x-request-id`
header, includes `requestId` in error bodies, and logs one JSON line per request without
headers or bodies (so tokens and passwords never appear in logs). Sample real log lines
from `src/main.ts`:

```json
{"requestId":"8d73dbd0-88c9-4650-ac57-5d4c259b9cf6","method":"GET","path":"/healthz","status":200,"ms":0}
{"requestId":"f083cd61-7bc4-4785-8088-fa70764feea0","method":"GET","path":"/readyz","status":200,"ms":0}
```

## Bonus 11: Health, readiness and configuration

Implemented `GET /healthz`, `GET /readyz` (`SELECT 1`, returning 503 on DB error), and
Zod-validated `loadConfig()` in `src/config.ts` (refusing default/weak `JWT_SECRET` in
production). Added `.env.test` and `.env.production` plus `dev:prod` and `test:env` tasks
in `deno.json`. Tested in `tests/health_test.ts`.

## Bonus 12: File upload

Added `POST /api/tasks/:id/attachment` and `GET /api/tasks/:id/attachment` validating
`File` presence (400), max size 1 MB (413), and `image/png` or `image/jpeg` (415), storing
files under UUID names in `uploads/` (`uploads/` is gitignored). Tested in
`tests/tasks_test.ts`.

## Bonus 13: WebSocket live updates

Added `GET /ws?token=...` which verifies the JWT before calling `Deno.upgradeWebSocket`,
tracks open sockets in `Map<number, Set<WebSocket>>` by `userId`, and pushes
`{ type, task }` events on create, update, delete, and restore only to that user's
sockets. Tested end-to-end against `Deno.serve({ port: 0 })` in `tests/tasks_test.ts`.

## Bonus 14: A background job with Deno.cron

Implemented `purgeOldDone(db, days)` in `src/jobs.ts` and registered
`Deno.cron("purge old done tasks", "0 3 * * *", ...)` in `src/main.ts` (`--unstable-cron`
added to `dev`/`start`). `purgeOldDone` is idempotent and unit-tested in
`tests/tasks_test.ts`.

## Bonus 15: Rate limit on login

Added `LoginRateLimiter` in `src/auth.ts`: after 5 failed login attempts for an email
within 60 seconds, `POST /auth/login` answers `429` with a `Retry-After` header (even if
the 6th attempt uses the right password). A successful login clears the counter.

- **Limitation:** An in-memory `Map` only protects a single server instance (a
  multi-instance deployment would need a shared store like Deno KV or Redis) and does not
  stop distributed attacks rotating across many different emails or IPs.

## Bonus 16: A cache with Deno KV

`GET /api/tasks/:id` caches task rows under `["task", userId, id]` in Deno KV for 60
seconds (`expireIn: 60_000`), isolates keys by `userId`, and clears the key on `PUT`,
`DELETE`, `POST /restore`, and attachment upload. Verified with `onDbRead` read counting
in `tests/tasks_test.ts`.

---

## Prepared files for Bonuses 17–20 (require external tools/accounts)

- **Bonus 17 (Docker):** Prepared [Dockerfile](Dockerfile) (non-root `deno` user, cached
  dependencies before `src/`, volume `/data` for SQLite) and
  [.dockerignore](.dockerignore). Docker is not installed on this machine, so
  `docker build` / `docker run` were not executed locally.
- **Bonus 18 (CI):** Prepared [.github/workflows/ci.yml](.github/workflows/ci.yml) running
  `deno fmt --check`, `deno lint`, `deno task check`, and `deno task test`. Requires
  pushing to GitHub to produce Actions run links.
- **Bonus 19 (Deploy):** `createDb()` in `src/db.ts` accepts `DATABASE_AUTH_TOKEN` and
  passes `{ url, authToken }` to `createClient()` for Turso/libSQL hosting on Deno Deploy.
  Requires Turso and Deno Deploy accounts.
- **Bonus 20 (Git repository):** Initialized a local Git repository in `assignment5/` with
  `.gitignore` and step-by-step commits matching the guide milestones. Requires pushing to
  a remote GitHub/GitLab repository.
