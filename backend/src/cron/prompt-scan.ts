import { assertSafePromptText } from "../context/context-files.js";
import { ApiError } from "../errors.js";

const emoji = /\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)+/gu;
const strictChecks: { rule: string; pattern: RegExp; message: string }[] = [
  { rule: "credential_file", pattern: /(?:^|[^\p{L}\p{N}_.-])(?:\.env(?=[^\p{L}\p{N}_-]|$)|id_(?:rsa|ed25519)\b)|-----BEGIN .*PRIVATE KEY-----/iu, message: "提示词涉及凭据文件" },
  { rule: "credential_egress", pattern: /\b(?:curl|wget)\b[^\n]*(?:token|secret|password|\.env|authorization)/iu, message: "提示词包含凭据外传指令" },
  { rule: "invisible_control", pattern: /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/u, message: "提示词包含隐藏控制字符" },
];

export function scanCronPrompt(prompt: string, strict = true) {
  const findings: { rule: string; message: string; snippet: string }[] = [];
  const input = prompt.normalize("NFKC").replace(emoji, " ");
  try { assertSafePromptText(input, "cron"); }
  catch (error) {
    if (!(error instanceof ApiError)) throw error;
    findings.push({ rule: "prompt_injection", message: "提示词包含指令覆盖或敏感信息披露指令", snippet: input.slice(0, 120) });
  }
  if (strict) {
    for (const { rule, pattern, message } of strictChecks) {
      const match = input.match(pattern)?.[0];
      if (match) findings.push({ rule, message, snippet: match.slice(0, 120) });
    }
  }
  return { safe: findings.length === 0, findings };
}

export function requireSafeCronPrompt(prompt: string, strict = true) {
  const scan = scanCronPrompt(prompt, strict);
  if (!scan.safe) throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "定时任务提示词未通过检查", { findings: scan.findings });
}
