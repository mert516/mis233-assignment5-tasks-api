// Mehmet Mert Kaya - 2024502147
import { createClient } from "@libsql/client";
import { and, count, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import * as schema from "../src/schema.ts";
import { tasks, users } from "../src/schema.ts";

const tempDb = await Deno.makeTempFile({ suffix: ".db" });
const client = createClient({ url: `file:${tempDb}` });
const logs: string[] = [];

const db = drizzle(client, {
  schema,
  logger: {
    logQuery(query: string) {
      logs.push(query);
    },
  },
});

await migrate(db, { migrationsFolder: "./drizzle" });

const [user] = await db
  .insert(users)
  .values({ email: "n1@example.com", passwordHash: "x", role: "user" })
  .returning();

await db.insert(tasks).values([
  { userId: user.id, title: "A", status: "todo" },
  { userId: user.id, title: "B", status: "in-progress" },
  { userId: user.id, title: "C", status: "done" },
]);

logs.length = 0;
const userTasks = await db
  .select()
  .from(tasks)
  .where(and(eq(tasks.userId, user.id), isNull(tasks.deletedAt)));
const naiveSummary: Record<string, number> = { todo: 0, "in-progress": 0, done: 0 };
for (const status of ["todo", "in-progress", "done"] as const) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(tasks)
    .where(
      and(eq(tasks.userId, user.id), eq(tasks.status, status), isNull(tasks.deletedAt)),
    );
  naiveSummary[status] = Number(n);
}
console.log("NAIVE TASK COUNT:", userTasks.length, "QUERY COUNT:", logs.length);
console.log("NAIVE SQL LOG:", logs);

logs.length = 0;
const grouped = await db
  .select({ status: tasks.status, n: count() })
  .from(tasks)
  .where(and(eq(tasks.userId, user.id), isNull(tasks.deletedAt)))
  .groupBy(tasks.status);
console.log("GROUPED QUERY COUNT:", logs.length, "RESULT:", grouped);
console.log("GROUPED SQL LOG:", logs);

client.close();
await Deno.remove(tempDb);
