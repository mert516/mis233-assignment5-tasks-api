// Mehmet Mert Kaya - 2024502147
import { z } from "zod";

const ConfigSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  DATABASE_URL: z.string().min(1).default("file:./tasks.db"),
  DATABASE_AUTH_TOKEN: z.string().optional(),
  JWT_SECRET: z.string().min(1).default("dev-secret"),
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  ADMIN_EMAIL: z.email().optional(),
}).superRefine((val, ctx) => {
  if (
    val.APP_ENV === "production" &&
    (val.JWT_SECRET === "dev-secret" ||
      val.JWT_SECRET === "change-me" ||
      val.JWT_SECRET.length < 16)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["JWT_SECRET"],
      message:
        "JWT_SECRET must be at least 16 characters and cannot be dev-secret or change-me in production",
    });
  }
});

export type AppConfig = z.infer<typeof ConfigSchema>;

/** Load and validate environment configuration once at startup. */
export function loadConfig(
  env: Record<string, string | undefined> = Deno.env.toObject(),
): AppConfig {
  const cleaned = {
    PORT: env.PORT === "" ? undefined : env.PORT,
    DATABASE_URL: env.DATABASE_URL === "" ? undefined : env.DATABASE_URL,
    DATABASE_AUTH_TOKEN: env.DATABASE_AUTH_TOKEN === ""
      ? undefined
      : env.DATABASE_AUTH_TOKEN,
    JWT_SECRET: env.JWT_SECRET === "" ? undefined : env.JWT_SECRET,
    APP_ENV: env.APP_ENV === "" ? undefined : env.APP_ENV,
    ADMIN_EMAIL: env.ADMIN_EMAIL === "" ? undefined : env.ADMIN_EMAIL,
  };
  const parsed = ConfigSchema.safeParse(cleaned);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }
  return parsed.data;
}
