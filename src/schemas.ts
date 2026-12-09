// Mehmet Mert Kaya - 2024502147
import { z } from "@hono/zod-openapi";

export const ErrorSchema = z.object({
  error: z.string(),
  issues: z.array(z.unknown()).optional(),
  requestId: z.string().optional(),
});

export const CredentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(8),
});

export const RegisterResponseSchema = z.object({
  id: z.number().int(),
  email: z.string(),
});

export const LoginResponseSchema = z.object({
  token: z.string(),
});

export const TaskStatusSchema = z.enum(["todo", "in-progress", "done"]);
export const TaskPrioritySchema = z.enum(["low", "medium", "high"]);

export const TaskSchema = z.object({
  id: z.number().int(),
  userId: z.number().int(),
  title: z.string(),
  status: TaskStatusSchema,
  priority: TaskPrioritySchema,
  dueDate: z.string().nullable(),
  attachment: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
});

export const TaskBodySchema = z.object({
  title: z.string().trim().min(1).max(100),
  status: TaskStatusSchema.default("todo"),
  priority: TaskPrioritySchema.default("medium"),
  dueDate: z.string().nullable().optional(),
});

export const TaskQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: TaskStatusSchema.optional(),
});

export const TaskPageSchema = z.object({
  items: z.array(TaskSchema),
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
});

export const IdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const OkSchema = z.object({
  ok: z.boolean(),
});

export const ReadySchema = z.object({
  ready: z.boolean(),
  error: z.string().optional(),
  requestId: z.string().optional(),
});

export const SummarySchema = z.object({
  todo: z.number().int(),
  "in-progress": z.number().int(),
  done: z.number().int(),
  total: z.number().int(),
});

export const AdminUsersSchema = z.object({
  users: z.array(
    z.object({
      id: z.number().int(),
      email: z.string(),
      role: z.enum(["user", "admin"]),
      createdAt: z.number().int(),
    }),
  ),
});

export const AttachmentResponseSchema = z.object({
  attachment: z.string(),
});
