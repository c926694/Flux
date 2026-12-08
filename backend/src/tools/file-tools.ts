import { constants, createWriteStream } from "node:fs";
import { appendFile, chmod, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { isWithin, permittedWorkspacePath } from "../context/context-files.js";
import { ApiError } from "../errors.js";
import { browseWorkspace } from "../routes/workspace.js";

export const filePath = z.string().min(1).max(4096).refine((path) => !path.includes("\0"));

export async function workspaceTarget(root: string, path: string,
  options: { cwd?: string; create?: boolean; directory?: boolean } = {}) {
  const candidate = resolve(root, options.cwd ?? ".", path);
  const blocked = () => new ApiError(400, "VALIDATION_ERROR", "路径必须为工作区内可访问的文件或目录");
  if (root !== await realpath(root) || isAbsolute(path) || !isWithin(root, candidate)
      || !permittedWorkspacePath(relative(root, candidate))) throw blocked();
  let resolved: string;
  try {
    resolved = await realpath(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!options.create) throw new ApiError(404, "NOT_FOUND", "工作区路径不存在");
    try {
      await lstat(candidate);
      throw blocked();
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure;
    }
    const parent = await realpath(resolve(candidate, ".."));
    if (!isWithin(root, parent) || !permittedWorkspacePath(relative(root, parent))) throw blocked();
    return join(parent, basename(candidate));
  }
  if (!isWithin(root, resolved) || !permittedWorkspacePath(relative(root, resolved))) throw blocked();
  const info = await stat(resolved);
  if (options.directory ? !info.isDirectory() : resolved !== root && !info.isFile()) throw blocked();
  return resolved;
}

export async function readWorkspaceFile(root: string, path: string) {
  await workspaceTarget(root, path);
  return browseWorkspace(root, path, "content");
}

export async function listWorkspaceFiles(root: string, path: string) {
  await workspaceTarget(root, path, { directory: true });
  const result = await browseWorkspace(root, path, "tree");
  if (!("entries" in result)) throw new Error("路径不是目录");
  return result;
}

export async function writeWorkspaceFile(root: string, path: string, content: string, append = false) {
  const target = await workspaceTarget(root, path, { create: true });
  if (target === root) throw new ApiError(400, "VALIDATION_ERROR", "只能写入普通文件");
  const cache = join(root, ".cache");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (await realpath(cache) !== cache) throw new ApiError(400, "VALIDATION_ERROR", "工作区缓存路径无效");
  const directory = await mkdtemp(join(cache, "flux-write-"));
  try {
    const staged = join(directory, "content");
    let existingMode: number | undefined;
    try { existingMode = (await stat(target)).mode & 0o777; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (append && existingMode !== undefined) {
      // 逐块复制原文件，保留原始字节且不受文本预览长度限制。
      const source = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        await pipeline(source.createReadStream(), createWriteStream(staged, { flags: "wx", mode: 0o600 }));
      } finally {
        await source.close();
      }
      await appendFile(staged, content);
    } else {
      await writeFile(staged, content, { flag: "wx", mode: 0o600 });
    }
    await chmod(staged, existingMode ?? 0o600);
    if (await realpath(dirname(target)) !== dirname(target)) {
      throw new ApiError(409, "CONFLICT", "写入期间目标目录已经改变");
    }
    // 暂存文件写完后一次替换，写入失败时原文件仍可读取。
    await rename(staged, target);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return { path, bytes: Buffer.byteLength(content) };
}

export async function patchWorkspaceFile(root: string, path: string, oldText: string, newText: string) {
  const result = await readWorkspaceFile(root, path);
  if (!("content" in result) || result.truncated) throw new ApiError(400, "VALIDATION_ERROR", "文件超出补丁读取范围");
  const first = result.content.indexOf(oldText);
  if (first < 0 || first !== result.content.lastIndexOf(oldText)) {
    throw new ApiError(409, "CONFLICT", "补丁原文需在文件中唯一出现");
  }
  return writeWorkspaceFile(root, path, result.content.slice(0, first) + newText + result.content.slice(first + oldText.length));
}

export async function deleteWorkspaceFile(root: string, path: string) {
  await workspaceTarget(root, path);
  const target = resolve(root, path);
  if (target === root) throw new ApiError(400, "VALIDATION_ERROR", "只能删除单个文件");
  await unlink(target);
  return { deleted: true, path };
}

// 仅在工作区搜索普通文本，忽略符号链接和依赖目录。
export async function searchWorkspace(root: string, path: string, query: string, signal: AbortSignal) {
  const base = await workspaceTarget(root, path, { directory: true });
  const matches: { path: string; line: number; text: string }[] = [];
  const dirs = [base];
  let scanned = 0;
  while (dirs.length && scanned < 1000 && matches.length < 50) {
    const dir = dirs.pop();
    if (!dir) break;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (++scanned > 1000 || matches.length >= 50) break;
      if (entry.name === "node_modules" || entry.name === ".cache" || !permittedWorkspacePath(entry.name) || entry.isSymbolicLink()) continue;
      const candidate = join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(candidate);
      if (!entry.isFile()) continue;
      const name = relative(root, candidate);
      const preview = await readWorkspaceFile(root, name);
      if (!("content" in preview) || preview.content.includes("\0")) continue;
      for (const [index, line] of preview.content.split(/\r?\n/u).entries()) {
        if (line.includes(query)) matches.push({ path: name, line: index + 1, text: line.slice(0, 500) });
        if (matches.length >= 50) break;
      }
    }
  }
  return { matches, scanned };
}
