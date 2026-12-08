import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { resolveProjectPath } from "../config.js";
import { ApiError } from "../errors.js";
import { workspaceRoot } from "./workspace.js";

export function registerFilesystemRoutes(app: FastifyInstance) {
  app.withTypeProvider<ZodTypeProvider>().get("/api/filesystem/dirs", {
    schema: { querystring: z.object({
      path: z.string().trim().max(4096).refine((path) => !path.includes("\0")).optional(),
      showHidden: z.enum(["true", "false"]).default("false"),
    }) },
  }, async ({ query }) => {
    const homePath = await workspaceRoot(homedir());
    let currentPath: string;
    try {
      currentPath = query.path ? await workspaceRoot(resolveProjectPath(query.path)) : homePath;
    } catch (error) {
      if (error instanceof ApiError) throw new ApiError(404, "NOT_FOUND", "目录不存在或无法访问");
      throw error;
    }
    const names = await readdir(currentPath);
    const entries = await Promise.all(names.filter((name) => query.showHidden === "true" || !name.startsWith("."))
      .map(async (name) => {
        try { return { name, path: await workspaceRoot(join(currentPath, name)) }; }
        catch (error) {
          if (error instanceof ApiError) return null;
          throw error;
        }
      }));
    const parent = dirname(currentPath);
    return { homePath, currentPath, parentPath: parent === currentPath ? null : parent,
      entries: entries.filter((entry) => entry !== null).sort((a, b) => a.name.localeCompare(b.name)) };
  });
}
