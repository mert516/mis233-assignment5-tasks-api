// Mehmet Mert Kaya - 2024502147
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "./db.ts";
import { tasks } from "./schema.ts";

/** Delete tasks with status `"done"` whose `createdAt` is older than `days` days. */
export async function purgeOldDone(database: Db, days = 30): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
  const removed = await database.pool.use((conn) =>
    conn
      .delete(tasks)
      .where(and(eq(tasks.status, "done"), lt(tasks.createdAt, cutoff)))
      .returning({ id: tasks.id })
  );
  return removed.length;
}
