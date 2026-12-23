import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("starts the built stdio entry and never prints clinical content on stdout outside MCP", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/cli.js", "mcp"],
    cwd: new URL("../../../", import.meta.url).pathname,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", chunk => { stderr += chunk.toString(); });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBe(21);
    expect(tools.find(tool => tool.name === "meuhedet_sign_in_status")?.annotations?.readOnlyHint).toBe(true);
    const status = await client.callTool({ name: "meuhedet_session_status", arguments: {} });
    expect(JSON.stringify(status)).toContain("sessionSaved");
    expect(stderr).toBe("");
  } finally { await client.close(); }
});

it("starts a read-only catalog even when booking is enabled in the environment", async () => {
  const config = await mkdtemp(join(tmpdir(), "meuhedet-read-only-test-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/cli.js", "mcp", "--read-only"],
    cwd: new URL("../../../", import.meta.url).pathname,
    env: { MEUHEDET_CONFIG_DIR: config, MEUHEDET_ENABLE_BOOKING: "1" },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual([
      "meuhedet_appointment_availability", "meuhedet_doctor_correspondence", "meuhedet_future_appointments", "meuhedet_institute_results", "meuhedet_lab_result",
      "meuhedet_lab_results", "meuhedet_lab_stickers", "meuhedet_past_appointments", "meuhedet_prepare_family_doctor_request",
      "meuhedet_prescription_history", "meuhedet_read_doctor_document", "meuhedet_read_institute_report", "meuhedet_read_visit_summary", "meuhedet_search_doctors",
      "meuhedet_search_laboratories", "meuhedet_session_status", "meuhedet_visit_referrals", "meuhedet_visit_summaries",
    ]);
    expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true);
    const result = await client.callTool({ name: "meuhedet_future_appointments", arguments: {} });
    expect(result.structuredContent).toMatchObject({ error: { code: "NOT_AUTHENTICATED" } });
  } finally {
    await client.close();
    await rm(config, { recursive: true, force: true });
  }
});

it("exposes only prepare and execute transfer in the explicit reschedule mode", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/cli.js", "mcp", "--reschedule"],
    cwd: new URL("../../../", import.meta.url).pathname,
    env: { MEUHEDET_ENABLE_BOOKING: "1" },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.find(tool => tool.name === "meuhedet_prepare_reschedule")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.filter(tool => tool.annotations?.readOnlyHint !== true).map(tool => tool.name)).toEqual(["meuhedet_execute_reschedule"]);
    expect(tools.some(tool => /sign_in|prepare_appointment|execute_appointment/.test(tool.name))).toBe(false);
  } finally { await client.close(); }
});
