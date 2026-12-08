import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { load } from "cheerio";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { ApiError } from "../errors.js";

const maxBytes = 512 * 1024;
type Page = { url: string; title: string; text: string; truncated: boolean };

export async function fetchPublicPage(url: string, signal: AbortSignal): Promise<Page> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  let target = new URL(url);
  for (let hop = 0; hop <= 4; hop += 1) {
    bounded.throwIfAborted();
    const result = await requestPage(target, bounded);
    if ("location" in result) { target = new URL(result.location, target); continue; }
    const $ = load(result.body);
    $("script,style,noscript,svg").remove();
    const html = result.contentType.includes("html");
    const title = html ? $("title").text().trim() : "";
    const text = (html ? $("body").text() : result.body).replace(/\s+/gu, " ").trim();
    return { url: target.href, title, text: text.slice(0, 24_000), truncated: result.truncated || text.length > 24_000 };
  }
  throw new ApiError(400, "VALIDATION_ERROR", "网页重定向次数过多");
}

// DNS 检查和实际连接使用同一地址。每个重定向目标都重新检查。
async function requestPage(url: URL, signal: AbortSignal): Promise<
  { location: string } | { body: string; contentType: string; truncated: boolean }
> {
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  const https = url.protocol === "https:";
  const port = https ? 443 : 80;
  if ((!https && url.protocol !== "http:") || (url.port && Number(url.port) !== port) || url.username || url.password) {
    throw blocked();
  }
  const records = await resolveAddresses(hostname, signal);
  if (!records.length || records.some(({ address }) => ipaddr.process(address).range() !== "unicast")) throw blocked();
  signal.throwIfAborted();
  const address = records[0]?.address;
  if (!address) throw blocked();
  return new Promise((resolve, reject) => {
    const request = (https ? httpsRequest : httpRequest)({
      hostname: address, port, path: url.pathname + url.search,
      ...(https && !ipaddr.isValid(hostname) ? { servername: hostname } : {}),
      headers: { Host: url.host, Accept: "text/html, text/plain", "User-Agent": "Flux/1.0" },
      method: "GET", signal, agent: false,
    }, (response) => {
      response.once("error", reject);
      const code = response.statusCode ?? 0;
      if (code >= 300 && code < 400 && response.headers.location) {
        resolve({ location: response.headers.location }); response.destroy(); return;
      }
      const contentType = response.headers["content-type"] ?? "";
      if (code < 200 || code >= 300 || !/^(?:text\/|application\/(?:json|xhtml\+xml))/iu.test(contentType)) {
        reject(new ApiError(502, "WEB_FETCH_FAILED", "网页没有返回可读取的正文", { status: code })); response.destroy(); return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer) => {
        const count = Math.min(chunk.length, maxBytes - length);
        chunks.push(chunk.subarray(0, count));
        length += count;
        if (count < chunk.length) {
          resolve({ body: Buffer.concat(chunks).toString("utf8"), contentType, truncated: true });
          response.destroy();
        }
      });
      response.once("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8"), contentType, truncated: false }));
    });
    request.once("error", reject);
    request.end();
  });
}

function blocked() { return new ApiError(400, "VALIDATION_ERROR", "只能读取公开 HTTP 或 HTTPS 网页"); }

// DNS 查询也计入网页读取时限。
async function resolveAddresses(hostname: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const abort = Promise.withResolvers<never>();
  const stop = () => abort.reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([lookup(hostname, { all: true, verbatim: true }), abort.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

const searchResponse = z.object({ web: z.object({ results: z.array(z.object({
  title: z.string(), url: z.string(), description: z.string().optional(),
})) }).optional() });

const deepSeekResponse = z.object({ results: z.array(z.object({
  title: z.string(), url: z.string(), snippet: z.string(),
})) });
export type SearchProvider = { name: "brave" | "deepseek"; apiKey: string };

export async function searchPublicWeb(query: string, limit: number, provider: SearchProvider, signal: AbortSignal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  if (provider.name === "deepseek") {
    const response = await fetch("https://api.deepseek.com/v1/tools/search", {
      method: "POST", headers: { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, count: limit }), signal: requestSignal, redirect: "error",
    });
    if (!response.ok) throw new ApiError(502, "WEB_SEARCH_FAILED", "网页搜索服务请求失败", { status: response.status });
    const { results } = deepSeekResponse.parse(await response.json());
    return { results: results.slice(0, limit).map(({ title, url, snippet }) => ({ title, url, description: snippet })) };
  }
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(limit));
  const response = await fetch(url, { headers: { "X-Subscription-Token": provider.apiKey, Accept: "application/json" },
    signal: requestSignal, redirect: "error" });
  if (!response.ok) throw new ApiError(502, "WEB_SEARCH_FAILED", "网页搜索服务请求失败", { status: response.status });
  return { results: searchResponse.parse(await response.json()).web?.results ?? [] };
}
