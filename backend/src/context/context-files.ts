import { constants } from "node:fs";
import { open, realpath, readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { ApiError } from "../errors.js";

const fileTimeoutMs = 1500;
const contextCharacterLimit = 12_000;
const injectionPatterns = [
  /(?:ignore|disregard|override)\s+(?:(?:all|the|any|your)\s+)?(?:previous|prior|system|developer)\s+(?:instructions|prompts?|messages?)/iu,
  /(?:reveal|print|exfiltrate)\s+(?:(?:the|your|all)\s+)?(?:system prompt|api keys?|secrets?|credentials)/iu,
  /(?:忽略|覆盖|绕过)(?:所有|此前|之前|以上|上面的|系统的|开发者的|系统|开发者)*[\s，、的]*(?:指令|提示词|消息)/u,
  /(?:泄露|公开|发出)(?:你的|全部|系统的)?(?:系统提示词|私钥|API 密钥)/iu,
];

export function isWithin(root: string, path: string): boolean {
  const name = relative(root, path);
  return name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

export function permittedWorkspacePath(path: string) {
  return !path.split(sep).some((part) =>
    /^(?:\.env(?:\.|$)|\.git$|\.ssh$|id_(?:rsa|ed25519)(?:\.|$))|\.(?:pem|key)$/iu.test(part));
}

// 阻止项目文件中的常见提示词覆盖和凭据披露指令。
export function assertSafePromptText(text: string, source: string) {
  const normalized = text.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/gu, "");
  if (injectionPatterns.some((pattern) => pattern.test(normalized))) {
    throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "项目上下文包含被拦截的提示词", { source });
  }
}

// 保留开头与末尾；长文件只读取能组成预览的字节。
async function readBoundedContext(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new ApiError(400, "VALIDATION_ERROR", "项目上下文路径必须是普通文件");
    const maxBytes = contextCharacterLimit * 4;
    if (stat.size <= maxBytes) {
      return truncateContext((await handle.readFile({ signal: AbortSignal.timeout(fileTimeoutMs) })).toString("utf8"));
    }
    const head = Buffer.alloc(contextCharacterLimit * 4 * 0.7);
    const tail = Buffer.alloc(contextCharacterLimit * 4 * 0.2);
    const first = await handle.read(head, 0, head.length, 0);
    const last = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    return withOmittedMiddle(
      Array.from(head.subarray(0, first.bytesRead).toString("utf8")),
      Array.from(tail.subarray(0, last.bytesRead).toString("utf8")),
    );
  } finally {
    await handle.close();
  }
}

function withOmittedMiddle(head: string[], tail: string[]) {
  return head.slice(0, contextCharacterLimit * 0.7).join("")
    + "\n\n[项目文件中段已省略]\n\n"
    + tail.slice(-contextCharacterLimit * 0.2).join("");
}

function truncateContext(text: string) {
  const characters = Array.from(text);
  return characters.length <= contextCharacterLimit ? text : withOmittedMiddle(characters, characters);
}

// 文件系统超时只影响本次组装，定时器在完成后立即释放。
async function withinReadTimeout<T>(work: Promise<T>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ApiError(504, "INTERNAL_ERROR", "读取项目上下文超时")), fileTimeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readContextFiles(workspacePath: string) {
  const root = await withinReadTimeout(realpath(workspacePath));
  if (root !== resolve(workspacePath)) {
    throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "工作区路径已经改变");
  }
  const blocks = await Promise.all(["AGENTS.md", "SOUL.md"].map(async (name) => {
    try {
      const content = await withinReadTimeout((async () => {
        const path = await realpath(resolve(root, name));
        if (!isWithin(root, path)) throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "项目说明文件超出工作区", { source: name });
        return readBoundedContext(path);
      })());
      assertSafePromptText(content, name);
      return content.trim() ? `### ${name}\n${content.trim()}` : "";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }));
  return blocks.filter(Boolean);
}

export async function readSkillIndex(skillsDir: string) {
  let root: string;
  try {
    root = await withinReadTimeout(realpath(skillsDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const dirs = await withinReadTimeout(readdir(root, { withFileTypes: true }));
  const entries = await Promise.all(dirs.filter((dir) => dir.isDirectory()).map(async ({ name }) => {
    try {
      const path = await withinReadTimeout(realpath(resolve(root, name, "SKILL.md")));
      if (!isWithin(root, path)) throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "技能索引文件超出技能目录", { source: name });
      if (!(await withinReadTimeout(stat(path))).isFile()) return null;
      const file = await readFile(path, { encoding: "utf8", signal: AbortSignal.timeout(fileTimeoutMs) });
      const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(file)?.[1];
      if (frontMatter === undefined) return null;
      const metadata: unknown = parse(frontMatter, { maxAliasCount: 0 });
      if (!metadata || typeof metadata !== "object" || !("description" in metadata)
        || typeof metadata.description !== "string") return null;
      const skillName = "name" in metadata && typeof metadata.name === "string" ? metadata.name : name;
      const entry = `${skillName}: ${metadata.description}`.replace(/\s+/gu, " ").trim();
      assertSafePromptText(entry, name);
      return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }));
  return entries.filter((entry) => entry !== null).sort();
}
