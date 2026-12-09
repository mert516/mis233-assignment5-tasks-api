// Mehmet Mert Kaya - 2024502147
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";
import { purgeOldDone } from "./jobs.ts";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, { authToken: config.DATABASE_AUTH_TOKEN });
await migrate(db);

// Bonus 14: daily background cleanup of tasks completed more than 30 days ago.
Deno.cron("purge old done tasks", "0 3 * * *", async () => {
  const removed = await purgeOldDone(db, 30);
  console.log(JSON.stringify({ job: "purge", removed }));
});

Deno.serve({ port: config.PORT }, createApp(db, { config }).fetch);
