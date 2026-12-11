import { Script } from "node:vm";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { MeuhedetClient, type MeuhedetSession } from "@meuhedet/core";
import { expect, it, vi } from "vitest";
import { createMeuhedetMcpServer } from "../src/tools";

it("issues once from the private card in the same chat and keeps the code out of model output", async () => {
  let now = 0;
  let session: MeuhedetSession = {
    provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01T00:00:00Z",
    cookies: { version: "tough-cookie@6.0.0", storeType: "MemoryCookieStore",
      rejectPublicSuffixes: true, enableLooseMode: false, allowSpecialUseDomain: true, cookies: [] },
  };
  const issue = vi.fn(async () => "0123");
  const server = createMeuhedetMcpServer({
    readOnly: true, inChatSignIn: true, now: () => now,
    approvalScope: ctx => String(ctx.mcpReq._meta?.scope ?? ""),
    store: { load: async () => session, save: async () => {}, delete: async () => {} },
    connect: data => Object.assign(new MeuhedetClient({ session: data }), { issueCardlessVisitCode: issue }),
  });
  const client = new Client({ name: "cardless-visit-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const open = () => client.callTool({ name: "meuhedet_cardless_visit", arguments: { language: "he" }, _meta: { scope: "test-chat" } });
  const submit = (token: unknown, scope = "test-chat") => client.callTool({
    name: "meuhedet_cardless_visit_action", arguments: { token }, _meta: { scope },
  });
  try {
    const tools = (await client.listTools()).tools;
    expect(tools.find(t => t.name === "meuhedet_cardless_visit_action")?._meta).toEqual({ ui: { visibility: ["app"] } });
    const uri = "ui://meuhedet/cardless-visit-v1.html";
    expect(tools.find(t => t.name === "meuhedet_cardless_visit")?._meta?.ui).toEqual({ resourceUri: uri });
    const [resource] = (await client.readResource({ uri })).contents;
    const html = "text" in resource ? resource.text : "";

    const first = await open();
    const token = first._meta?.token;
    expect(token).toBeTypeOf("string");
    expect(JSON.stringify(first.content)).not.toContain(token);
    expect(issue).not.toHaveBeenCalled();
    expect((await submit(token, "different-chat")).isError).toBe(true);
    expect(issue).not.toHaveBeenCalled();
    const result = await submit(token);
    expect(result._meta).toEqual({ confirmationCode: "0123" });
    expect(JSON.stringify([result.content, result.structuredContent])).not.toContain("0123");

    const elements = new Map(["title", "issue", "code", "status", "card"].map(id => [id, {
      textContent: "", hidden: true, disabled: true,
      addEventListener(_name: string, onClick: typeof click) { click = onClick; },
    }]));
    let click!: (event: { isTrusted: boolean }) => Promise<void>;
    let receive!: (event: object) => void;
    let cardCalls = 0;
    const setProperty = vi.fn();
    const root = { lang: "", style: { colorScheme: "", setProperty, removeProperty: vi.fn() } };
    const parent = { postMessage(request: { id?: number; method: string }) {
      if (!request.id) return;
      if (request.method === "tools/call") cardCalls++;
      queueMicrotask(() => receive({ source: parent, origin: "https://chatgpt.com", data: {
        jsonrpc: "2.0", id: request.id, result: request.method === "tools/call" ? result :
          { hostContext: { theme: "dark", locale: "en-US", styles: { variables: { "--color-text-primary": "#eee" } } } },
      } }));
    } };
    new Script(html.match(/<script>([\s\S]+)<\/script>/)![1]).runInNewContext({
      document: { documentElement: root, getElementById: (id: string) => elements.get(id) },
      window: { parent, addEventListener: (_name: string, listener: typeof receive) => { receive = listener; } },
      ResizeObserver: class { observe() {} }, setTimeout, clearTimeout,
    });
    receive({ source: parent, origin: "https://chatgpt.com", data: {
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params: first,
    } });
    expect(elements.get("issue")?.disabled).toBe(false);
    expect(elements.get("title")?.textContent).toBe("ביקור ללא כרטיס");
    expect(elements.get("card")).toMatchObject({ lang: "he", dir: "rtl" });
    await click({ isTrusted: false });
    expect(cardCalls).toBe(0);
    await click({ isTrusted: true });
    expect(cardCalls).toBe(1);
    expect(elements.get("code")).toMatchObject({ hidden: false, textContent: "0123" });
    expect(root.style.colorScheme).toBe("dark");
    expect(setProperty).toHaveBeenCalledWith("--color-text-primary", "#eee");
    receive({ source: parent, origin: "https://chatgpt.com", data: {
      jsonrpc: "2.0", method: "ui/notifications/host-context-changed",
      params: { theme: "light", styles: { variables: { "--color-text-primary": "#111" } } },
    } });
    expect(root.style.colorScheme).toBe("light");
    expect(setProperty).toHaveBeenLastCalledWith("--color-text-primary", "#111");

    expect((await submit(token)).isError).toBe(true);
    expect(issue).toHaveBeenCalledOnce();

    const oldSession = (await open())._meta?.token;
    session = { ...session, authenticatedAt: "2026-01-01T00:01:00Z" };
    expect((await submit(oldSession)).isError).toBe(true);
    const expiring = (await open())._meta?.token;
    now += 300_000;
    expect((await submit(expiring)).isError).toBe(true);
    expect(issue).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
  }
});
