import { createServer, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createAccountRuntime, createMeuhedetMcpServer, type McpOptions } from "./tools";

const maxBodyBytes = 64 * 1024;
const mcpUrl = "http://localhost/mcp";

export function createMeuhedetHttpMcp(options: McpOptions = {}) {
  const scope: NonNullable<McpOptions["approvalScope"]> = ctx => {
    const fields = ["openai/organization", "openai/subject", "openai/session"].map(key => ctx.mcpReq._meta?.[key]);
    if (fields.some(value => typeof value !== "string" || !value || value.length > 512)) return undefined;
    return JSON.stringify(fields);
  };
  const config: McpOptions = { ...options, readOnly: true, allowBooking: false,
    allowReschedule: options.allowReschedule === true, previewReschedule: true, approvalScope: scope };
  const account = createAccountRuntime(config);
  const handler = createMcpHandler(() => createMeuhedetMcpServer(config, account), { maxRequestBodySize: maxBodyBytes });
  return { handler, close: account.close };
}

async function requestBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBodyBytes) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function serveMeuhedetHttpMcp(socket: string, options: McpOptions) {
  const app = createMeuhedetHttpMcp(options);
  const listener = createServer(async (req, res) => {
    try {
      if (req.url !== "/mcp" || req.headers.host !== "localhost") {
        res.writeHead(404).end();
        return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined || key === "connection" || key === "transfer-encoding") continue;
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      const body = req.method === "POST" ? await requestBody(req) : undefined;
      if (body === null) {
        res.writeHead(413).end();
        return;
      }
      const disconnect = new AbortController();
      res.once("close", () => disconnect.abort());
      const request = new Request(mcpUrl, { method: req.method, headers, body, signal: disconnect.signal });
      const response = await app.handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>)
          .on("error", () => res.destroy()).pipe(res);
      } else res.end();
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  listener.requestTimeout = 15_000;
  listener.headersTimeout = 10_000;
  // No TCP listener: the local tunnel service is the sole network path.
  const mask = process.umask(0o077);
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(socket, () => { listener.off("error", reject); resolve(); });
    });
  } catch (error) {
    app.close();
    throw error;
  } finally {
    process.umask(mask);
  }
  return {
    async close() {
      app.close();
      await new Promise<void>(resolve => {
        listener.close(() => resolve());
        listener.closeAllConnections();
      });
    },
  };
}
