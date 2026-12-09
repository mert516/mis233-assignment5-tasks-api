// Mehmet Mert Kaya - 2024502147
import { count, eq } from "drizzle-orm";
import { hashPassword } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, migrate } from "../src/db.ts";
import { tasks, users } from "../src/schema.ts";

if (Deno.env.get("APP_ENV") === "production") {
  console.error("Refusing to run seed script in production!");
  Deno.exit(1);
}

const config = loadConfig();

const database = createDb(config.DATABASE_URL, { authToken: config.DATABASE_AUTH_TOKEN });
await migrate(database);

const passwordHash = await hashPassword("password123");

await database.db
  .insert(users)
  .values([
    { email: "demo@example.com", passwordHash, role: "user" },
    { email: "admin@example.com", passwordHash, role: "admin" },
  ])
  .onConflictDoNothing();

const seededUsers = await database.db
  .select()
  .from(users)
  .where(eq(users.email, "demo@example.com"));
const adminUsers = await database.db
  .select()
  .from(users)
  .where(eq(users.email, "admin@example.com"));

const allSeeded = [...seededUsers, ...adminUsers];
const statuses = ["todo", "in-progress", "done"] as const;
const priorities = ["low", "medium", "high"] as const;

let insertedTasks = 0;
for (const u of allSeeded) {
  const [{ existing }] = await database.db
    .select({ existing: count() })
    .from(tasks)
    .where(eq(tasks.userId, u.id));
  if (Number(existing) > 0) continue;

  const batch = Array.from({ length: 10 }, (_, idx) => ({
    userId: u.id,
    title: `Demo task ${idx + 1} for ${u.email}`,
    status: statuses[idx % statuses.length],
    priority: priorities[idx % priorities.length],
  }));
  await database.db.insert(tasks).values(batch);
  insertedTasks += batch.length;
}

console.log(
  JSON.stringify({
    seededUsers: allSeeded.map((u) => ({ email: u.email, role: u.role })),
    insertedTasks,
  }),
);
database.close();
