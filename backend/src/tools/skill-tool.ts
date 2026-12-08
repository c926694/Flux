import { mkdir, readdir, realpath, readFile, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { assertSafePromptText, isWithin } from "../context/context-files.js";
import { ApiError } from "../errors.js";

export const skillName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u);
export const skillBody = z.object({
  description: z.string().trim().min(1).max(400),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  body: z.string().max(200_000),
});
const metadata = skillBody.pick({ description: true, tags: true });
const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

export class SkillRegistry {
  constructor(private readonly directory: string) {}

  async list() {
    await mkdir(this.directory, { recursive: true });
    const entries = await readdir(this.directory, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !skillName.safeParse(entry.name).success) continue;
      try {
        const { body: _body, ...meta } = await this.get(entry.name);
        result.push(meta);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "NOT_FOUND")) throw error;
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(name: string) {
    const root = await realpath(this.directory);
    const { filePath, updatedAt } = await this.existing(root, name);
    const text = await readFile(filePath, "utf8");
    const match = header.exec(text);
    if (!match?.[1]) throw new ApiError(400, "VALIDATION_ERROR", "技能缺少 YAML 元信息");
    const value = metadata.parse(parse(match[1], { maxAliasCount: 0 }));
    return { name, ...value, filePath, updatedAt, body: text.slice(match[0].length) };
  }

  async put(name: string, value: z.infer<typeof skillBody>) {
    assertSafePromptText(value.description + "\n" + value.body, name);
    await mkdir(this.directory, { recursive: true });
    const root = await realpath(this.directory);
    const dir = resolve(root, name);
    await mkdir(dir, { recursive: true });
    if (await realpath(dir) !== dir) throw new ApiError(400, "VALIDATION_ERROR", "技能目录必须为普通目录");
    try { await this.existing(root, name); }
    catch (error) { if (!(error instanceof ApiError && error.code === "NOT_FOUND")) throw error; }
    const file = resolve(dir, "SKILL.md");
    await writeFile(file, `---\n${stringify({ name, description: value.description, tags: value.tags })}---\n${value.body}`, "utf8");
    return this.get(name);
  }

  async remove(name: string) {
    const root = await realpath(this.directory);
    await this.existing(root, name);
    await rm(resolve(root, name), { recursive: true });
    return { deleted: true, name };
  }

  // 通过规范路径读取技能，避免访问符号链接指向的目录或文件。
  private async existing(root: string, name: string) {
    const expected = resolve(root, name, "SKILL.md");
    try {
      const filePath = await realpath(expected);
      if (filePath !== expected || !isWithin(root, filePath)) throw new ApiError(400, "VALIDATION_ERROR", "技能文件路径不合法");
      const info = await stat(filePath);
      if (!info.isFile()) throw new ApiError(404, "NOT_FOUND", "技能不存在");
      return { filePath, updatedAt: info.mtime.toISOString() };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ApiError(404, "NOT_FOUND", "技能不存在");
      throw error;
    }
  }
}
