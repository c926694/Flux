import type { ServerResponse } from "node:http";

// 请求正文读完后连接可能仍在使用，只有响应提前关闭才取消操作。
export async function withResponseSignal<T>(response: ServerResponse, work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const close = () => { if (!response.writableFinished) controller.abort(); };
  response.once("close", close);
  if (response.destroyed) close();
  try {
    return await work(controller.signal);
  } finally {
    response.removeListener("close", close);
  }
}
