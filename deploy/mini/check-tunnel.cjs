const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { request } = require("node:http");

const socketPath = "/run/tunnel/meuhedet-mcp.sock";
let requestId = 0;
let protocolVersion;
let sessionId;

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const headers = { host: "localhost", accept: "application/json, text/event-stream", "content-type": "application/json" };
    if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const req = request({ socketPath, path: "/mcp", method: "POST", headers, timeout: 8000 }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        body += chunk;
        if (body.length > 2_000_000) req.destroy(new Error("MCP response too large"));
      });
      res.on("error", reject);
      res.on("end", () => {
        try {
          assert.equal(res.statusCode, 200);
          sessionId = res.headers["mcp-session-id"] ?? sessionId;
          const messages = body.startsWith("{") ? [body] :
            body.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => line.slice(6));
          const response = messages.map(message => JSON.parse(message)).find(message => message.id === id);
          assert.ok(response?.result, method + " failed");
          resolve(response.result);
        } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error(method + " timed out")));
    req.end(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

async function list(method, field) {
  const items = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const result = await rpc(method, cursor ? { cursor } : {});
    assert.ok(Array.isArray(result[field]));
    items.push(...result[field]);
    if (!result.nextCursor) return items;
    assert.notEqual(result.nextCursor, cursor);
    cursor = result.nextCursor;
  }
  throw new Error(method + " exceeded the page limit");
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

async function main() {
  const init = await rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "meuhedet-release", version: "1" },
  });
  protocolVersion = init.protocolVersion;
  const tools = (await list("tools/list", "tools")).sort((a, b) => a.name.localeCompare(b.name));
  for (const name of ["meuhedet_session_status", "meuhedet_sign_in", "meuhedet_future_appointments"]) {
    assert.ok(tools.some(tool => tool.name === name), name);
  }
  const resources = (await list("resources/list", "resources")).sort((a, b) => a.uri.localeCompare(b.uri));
  const cards = [];
  for (const resource of resources.filter(resource => resource.uri.startsWith("ui://"))) {
    const content = await rpc("resources/read", { uri: resource.uri });
    assert.ok(content.contents?.some(item => item.uri === resource.uri && typeof item.text === "string"));
    cards.push(content);
  }
  const status = await rpc("tools/call", { name: "meuhedet_session_status", arguments: {} });
  assert.equal(typeof status.structuredContent?.sessionSaved, "boolean");
  const catalog = canonical({ instructions: init.instructions, tools, resources, cards });
  const fingerprint = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  console.log(fingerprint);
}

main().catch(error => {
  console.error("MCP release probe failed:", error.code ?? error.message);
  process.exitCode = 1;
});
