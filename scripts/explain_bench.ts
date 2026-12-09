// Mehmet Mert Kaya - 2024502147
import { createClient } from "@libsql/client";

const tempDb = await Deno.makeTempFile({ suffix: ".db" });
const client = createClient({ url: `file:${tempDb}` });

await client.execute(
  "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE)",
);
await client.execute(
  "CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL)",
);

for (let u = 1; u <= 20; u++) {
  await client.execute({
    sql: "INSERT INTO users (email) VALUES (?)",
    args: [`user${u}@example.com`],
  });
}

const statuses = ["todo", "in-progress", "done"];
const priorities = ["low", "medium", "high"];
for (let batchStart = 0; batchStart < 20_000; batchStart += 500) {
  const stmts = [];
  for (let i = 0; i < 500; i++) {
    const id = batchStart + i;
    stmts.push({
      sql: "INSERT INTO tasks (user_id, title, status, priority) VALUES (?, ?, ?, ?)",
      args: [
        (id % 20) + 1,
        `Task ${id}`,
        statuses[id % 3],
        priorities[id % 3],
      ],
    });
  }
  await client.batch(stmts);
}

const planBefore = await client.execute({
  sql: "EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE user_id = ? AND status = ?",
  args: [5, "todo"],
});
const t0 = performance.now();
for (let i = 0; i < 50; i++) {
  await client.execute({
    sql: "SELECT * FROM tasks WHERE user_id = ? AND status = ?",
    args: [5, "todo"],
  });
}
const msBefore = Number((performance.now() - t0).toFixed(2));

await client.execute(
  "CREATE INDEX idx_tasks_user_status ON tasks(user_id, status)",
);

const planAfter = await client.execute({
  sql: "EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE user_id = ? AND status = ?",
  args: [5, "todo"],
});
const t1 = performance.now();
for (let i = 0; i < 50; i++) {
  await client.execute({
    sql: "SELECT * FROM tasks WHERE user_id = ? AND status = ?",
    args: [5, "todo"],
  });
}
const msAfter = Number((performance.now() - t1).toFixed(2));

console.log("PLAN BEFORE:", planBefore.rows.map((r) => r.detail));
console.log("50 QUERIES BEFORE (ms):", msBefore);
console.log("PLAN AFTER:", planAfter.rows.map((r) => r.detail));
console.log("50 QUERIES AFTER (ms):", msAfter);

client.close();
await Deno.remove(tempDb);
