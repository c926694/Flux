const patterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu,
  /\b(?:sk-(?:proj-)?|ghp_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}\b/gu,
  /\b(?:api[_ -]?key|token|secret|password|passwd)\s*[:=]\s*["']?([A-Za-z0-9._~+/-]{8,})["']?/giu,
];
const jsonSecret = /("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd)"\s*:\s*")([^"\\]{8,})(")/giu;

export function redactForProvider(text: string, learned: ReadonlySet<string> = new Set()) {
  let result = text.replace(jsonSecret, "$1[REDACTED]$3");
  for (const pattern of patterns) result = result.replace(pattern, "[REDACTED]");
  for (const value of [...learned].sort((a, b) => b.length - a.length)) {
    if (value.length >= 8) result = result.replaceAll(value, "[REDACTED]");
  }
  return result;
}

// 收集正文中已识别的值，输出端也能清除脱离字段名的同一值。
export function learnSecrets(text: string, existing: readonly string[] = []) {
  const secrets = new Set(existing.filter((value) => value.length >= 8));
  for (const [, , value] of text.matchAll(jsonSecret)) {
    if (value) secrets.add(value);
  }
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[0].replace(/^Bearer\s+/iu, "");
      if (value.length >= 8) secrets.add(value);
    }
  }
  return secrets;
}
