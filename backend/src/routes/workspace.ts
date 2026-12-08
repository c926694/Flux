import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isWithin, permittedWorkspacePath } from "../context/context-files.js";
import { ApiError } from "../errors.js";

const previewLimit = 200 * 1024;

export async function workspaceRoot(path: string): Promise<string> {
  try {
    const root = await realpath(path);
    if ((await stat(root)).isDirectory()) return root;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  throw new ApiError(400, "VALIDATION_ERROR", "工作区必须是可访问的目录");
}

export async function scopedWorkspace(path: string, accessRoot: string) {
  const root = await workspaceRoot(path);
  const access = await workspaceRoot(accessRoot);
  if (!isWithin(access, root) || !permittedWorkspacePath(relative(access, root))) {
    throw new ApiError(400, "VALIDATION_ERROR", "工作区必须位于服务配置的目录内");
  }
  return root;
}

export async function browseWorkspace(workspacePath: string, path: string, mode: "tree" | "content") {
  try {
    const root = await realpath(workspacePath);
    if (root !== workspacePath) throw new ApiError(400, "VALIDATION_ERROR", "工作区路径已经改变");
    const candidate = resolve(root, path);
    if (isAbsolute(path) || !isWithin(root, candidate) || !permittedWorkspacePath(relative(root, candidate))) throw invalidPath();
    const target = await realpath(candidate);
    if (!isWithin(root, target) || !permittedWorkspacePath(relative(root, target))) throw invalidPath();
    const currentPath = displayPath(root, candidate);
    const info = await stat(target);
    if (mode === "content") {
      if (!info.isFile()) throw new ApiError(400, "VALIDATION_ERROR", "内容预览需要指定普通文件");
      return await previewFile(target, currentPath);
    }
    if (!info.isDirectory()) throw new ApiError(400, "VALIDATION_ERROR", "目录浏览需要指定目录");
    const entries = await readdir(target);
    const rows = await Promise.all(entries.map((name) => describeEntry(root, join(candidate, name))));
    return { workspacePath: root, currentPath, entries: rows.filter((entry) => entry !== null) };
  } catch (error) {
    if (isMissing(error)) throw new ApiError(404, "NOT_FOUND", "工作区文件或目录不存在");
    throw error;
  }
}

function isMissing(error: unknown) {
  return ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "");
}

function invalidPath() {
  return new ApiError(400, "VALIDATION_ERROR", "路径必须位于当前会话的工作区内");
}

function displayPath(root: string, path: string) {
  return relative(root, path).split(sep).join("/") || ".";
}

// 目录列表只返回解析后仍位于工作区内的普通文件和子目录。
async function describeEntry(root: string, path: string) {
  try {
    const target = await realpath(path);
    if (!isWithin(root, target) || !permittedWorkspacePath(relative(root, path)) ||
      !permittedWorkspacePath(relative(root, target))) return null;
    const info = await stat(target);
    if (!info.isDirectory() && !info.isFile()) return null;
    return {
      name: basename(path),
      path: displayPath(root, path),
      type: info.isDirectory() ? "directory" : "file",
      size: info.isDirectory() ? 0 : info.size,
      updatedAt: info.mtime.toISOString(),
    };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

// 读取预览所需的字节，使用流式解码保留末尾的 UTF-8 字符边界。
async function previewFile(target: string, path: string) {
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ApiError(400, "VALIDATION_ERROR", "内容预览需要指定普通文件");
    const buffer = Buffer.alloc(previewLimit);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const truncated = info.size > offset;
    const content = new TextDecoder().decode(buffer.subarray(0, offset), { stream: truncated });
    return { path, content, size: info.size, truncated };
  } finally {
    await handle.close();
  }
}
