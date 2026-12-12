import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, expect, it, vi } from "vitest";
import type { MeuhedetSession } from "@meuhedet/core";
import { createMeuhedetMcpServer } from "../src/tools";
import { createMeuhedetHttpMcp } from "../src/http";
import { createSignInRuntime, type LoginDetails } from "../src/sign-in";
import { Script } from "node:vm";
import { signInComponent } from "../src/sign-in-component";

const connections: Array<{ client: Client; server: ReturnType<typeof createMeuhedetMcpServer> }> = [];
afterEach(async () => { for (const { client, server } of connections.splice(0)) { await client.close(); await server.close(); } });
async function fixture(initialProfile: LoginDetails | null = null) {
  let saved: MeuhedetSession | null = null;
  let profile = initialProfile;
  let clock = 0;
  const session = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: { cookies: [] } } as unknown as MeuhedetSession;
  const auth = {
    beginLogin: vi.fn(async () => ({ id: "synthetic-challenge" })),
    completeLogin: vi.fn(async () => session),
    cancelLogin: vi.fn(async () => {}),
  };
  const save = vi.fn(async (value: MeuhedetSession) => { saved = value; });
  const profileSave = vi.fn(async (value: LoginDetails) => { profile = value; });
  const profileDelete = vi.fn(async () => { profile = null; });
  const server = createMeuhedetMcpServer({ store: { load: async () => saved, save, delete: async () => { saved = null; } }, profileStore: { load: async () => profile, save: profileSave, delete: profileDelete }, createAuth: () => auth, now: () => clock });
  const client = new Client({ name: "sign-in-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  connections.push({ client, server });
  const start = () => client.callTool({ name: "meuhedet_sign_in", arguments: {} });
  const action = (flowId: unknown, action: string, fields = {}) => client.callTool({ name: "meuhedet_sign_in_action", arguments: { flowId, action, ...fields } });
  return { client, auth, save, profileSave, profileDelete, start, action, clearSession: () => { saved = null; }, advance: () => { clock += 600_001; } };
}

it("exposes a native UI resource and keeps credential submission tools app-only", async () => {
  const f = await fixture();
  const tools = (await f.client.listTools()).tools;
  const launcher = tools.find(tool => tool.name === "meuhedet_sign_in")!;
  const action = tools.find(tool => tool.name === "meuhedet_sign_in_action")!;
  expect(launcher.inputSchema.properties).toMatchObject({
    resumeRequest: { type: "boolean" }, language: { enum: ["en", "ru", "he"] },
  });
  const localized = await f.client.callTool({ name: "meuhedet_sign_in", arguments: { language: "ru" } });
  expect(localized._meta?.language).toBe("ru");
  expect(action._meta).toEqual({ ui: { visibility: ["app"] } });
  const uri = (launcher._meta?.ui as { resourceUri: string }).resourceUri;
  const resource = await f.client.readResource({ uri });
  const content = resource.contents[0];
  expect(content.mimeType).toBe("text/html;profile=mcp-app");
  const html = "text" in content ? content.text : "";
  expect(html).toContain("ui/initialize");
  expect(html).toContain("tools/call");
  expect(() => new Script(html.match(/<script>([\s\S]*)<\/script>/)![1])).not.toThrow();
  expect(html).not.toMatch(/fetch\(|XMLHttpRequest|localStorage|sessionStorage/);
});

it.each(["otp", "complete"] as const)("checks whether the OTP was processed after a host error (%s)", async recoveredState => {
  type Request = { id?: number; method: string; params?: { arguments?: { action: string; code?: string } } };
  const handlers = new Map<string, (event: { preventDefault(): void; isTrusted: boolean }) => Promise<void>>();
  const elements = new Map<string, { hidden: boolean; textContent: string; disabled: boolean }>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, textContent: "", disabled: false,
      ...{ addEventListener: (name: string, fn: never) => handlers.set(id + ":" + name, fn),
        reset() {}, replaceChildren() {}, focus() {} },
    });
    return elements.get(id)!;
  };
  let receive: (event: object) => void = () => {};
  const requests: Request[] = [];
  const parent = { postMessage(request: Request) {
    requests.push(request);
    if (!request.id) return;
    const action = request.params?.arguments?.action;
    const reply = action === "otp" ? { error: { code: -32000, message: "untrusted detail with 123456" } } :
      { result: { structuredContent: { state: recoveredState }, _meta: { flowId: "test-capability" } } };
    queueMicrotask(() => receive({ source: parent, origin: "https://chatgpt.com", data: { jsonrpc: "2.0", id: request.id, ...reply } }));
  } };
  new Script(signInComponent.match(/<script>([\s\S]*)<\/script>/)![1]).runInNewContext({
      window: { parent, addEventListener: (_name: string, fn: typeof receive) => { receive = fn; } },
      document: { getElementById },
      FormData: class { *[Symbol.iterator]() { yield ["code", "123456"]; } },
      ResizeObserver: class { observe() {} }, setTimeout, clearTimeout,
  });
  receive({ source: parent, origin: "https://chatgpt.com", data: { jsonrpc: "2.0", method: "ui/notifications/tool-result",
    params: { structuredContent: { state: "otp" }, _meta: { flowId: "test-capability", resumeRequest: true } } } });
  await handlers.get("form:submit")!({ preventDefault() {}, isTrusted: true });
  expect(requests.flatMap(req => req.params?.arguments?.action ?? [])).toEqual(["otp", "state"]);
  const followUps = requests.filter(req => req.method === "ui/message");
  expect(followUps).toHaveLength(recoveredState === "complete" ? 1 : 0);
  expect(JSON.stringify(followUps)).not.toMatch(/123456|test-capability/);
  expect(getElementById("form").hidden).toBe(recoveredState === "complete");
  expect(getElementById("message").textContent).not.toContain("123456");
  if (recoveredState === "otp") expect(getElementById("message").textContent).toContain("-32000");
  else expect(getElementById("title").textContent).toBe("Your account is connected");
});

it("keeps the flow capability out of model-facing output and never echoes credentials", async () => {
  const f = await fixture();
  const started = await f.start();
  const id = started._meta?.flowId;
  expect(id).toBeTypeOf("string");
  expect(JSON.stringify(started.content)).not.toContain(id as string);
  expect(started.structuredContent).toEqual({ state: "credentials" });
  const otp = await f.action(id, "credentials", { username: "123456789", mobilePhoneNumber: "0521234567" });
  expect(otp.structuredContent).toEqual({ state: "otp" });
  expect(JSON.stringify(otp)).not.toContain("123456789");
  expect(JSON.stringify(otp)).not.toContain("0521234567");
  expect(f.save).not.toHaveBeenCalled();
  expect(f.profileSave).not.toHaveBeenCalled();
  const done = await f.action(id, "otp", { code: "123456" });
  expect(done.structuredContent).toEqual({ state: "complete" });
  expect(JSON.stringify(done)).not.toContain("123456");
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.profileSave).toHaveBeenCalledWith({ username: "123456789", mobilePhoneNumber: "0521234567" });
  expect((await f.start()).structuredContent).toEqual({ state: "complete" });
  await f.action(id, "otp", { code: "123456" });
  expect(f.save).toHaveBeenCalledTimes(1);
});

it("rejects wrong capabilities and out-of-order actions before transmitting credentials", async () => {
  const f = await fixture();
  const started = await f.start();
  expect((await f.action("00000000-0000-4000-8000-000000000000", "credentials", { username: "123456789", mobilePhoneNumber: "0521234567" })).isError).toBe(true);
  expect((await f.action(started._meta?.flowId, "otp", { code: "123456" })).isError).toBe(true);
  expect(f.auth.beginLogin).not.toHaveBeenCalled();
  expect(f.auth.completeLogin).not.toHaveBeenCalled();
});

it("does not persist expired or cancelled flows", async () => {
  const f = await fixture();
  const started = await f.start();
  await f.action(started._meta?.flowId, "credentials", { username: "123456789", mobilePhoneNumber: "0521234567" });
  f.advance();
  expect((await f.action(started._meta?.flowId, "otp", { code: "123456" })).structuredContent).toEqual({ state: "expired" });
  expect(f.save).not.toHaveBeenCalled();
  const next = await f.start();
  expect(next._meta?.flowId).not.toBe(started._meta?.flowId);
  expect((await f.action(next._meta?.flowId, "cancel")).structuredContent).toEqual({ state: "cancelled" });
  expect(f.save).not.toHaveBeenCalled();
  expect(f.profileSave).not.toHaveBeenCalled();
});

it("does not expose upstream secrets on authentication failure", async () => {
  const f = await fixture();
  const started = await f.start();
  f.auth.beginLogin.mockRejectedValue(new Error("cookie=synthetic-private-value"));
  const result = await f.action(started._meta?.flowId, "credentials", { username: "123456789", mobilePhoneNumber: "0521234567" });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).not.toContain("synthetic-private-value");
  expect(f.save).not.toHaveBeenCalled();
  expect(f.profileSave).not.toHaveBeenCalled();
});

it("reuses a saved profile after session expiry without returning personal details", async () => {
  const details = { username: "123456789", mobilePhoneNumber: "0521234567" };
  const f = await fixture(details);
  const started = await f.start();
  expect(started._meta?.hasSavedDetails).toBe(true);
  expect(JSON.stringify(started)).not.toContain(details.username);
  expect(JSON.stringify(started)).not.toContain(details.mobilePhoneNumber);
  expect((await f.action(started._meta?.flowId, "saved")).structuredContent).toEqual({ state: "otp" });
  expect(f.auth.beginLogin).toHaveBeenCalledWith(details);
  await f.action(started._meta?.flowId, "otp", { code: "123456" });
  f.clearSession();
  const again = await f.start();
  expect(again._meta?.hasSavedDetails).toBe(true);
  expect((await f.action(again._meta?.flowId, "saved")).structuredContent).toEqual({ state: "otp" });
});

it("forgets saved details and requires new credentials before requesting SMS", async () => {
  const f = await fixture({ username: "123456789", mobilePhoneNumber: "0521234567" });
  const started = await f.start();
  const forgotten = await f.action(started._meta?.flowId, "forget");
  expect(forgotten._meta?.hasSavedDetails).toBe(false);
  expect(f.profileDelete).toHaveBeenCalledOnce();
  expect((await f.action(started._meta?.flowId, "saved")).isError).toBe(true);
  expect(f.auth.beginLogin).not.toHaveBeenCalled();
});

it.each(["ChatGPT", "custom host"])("binds the HTTP sign-in flow to a conversation in %s", async host => {
  const details = { username: "123456789", mobilePhoneNumber: "0521234567" };
  const session = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  const save = vi.fn(async () => {});
  const beginLogin = vi.fn(async () => ({ id: "demo-challenge" }));
  const completeLogin = vi.fn(async () => session);
  let chat = "demo-chat", identity = "demo-user";
  const customScope = () => identity ? JSON.stringify([identity, chat]) : undefined;
  const http = createMeuhedetHttpMcp({ inChatSignIn: true, familyProfiles: false,
    approvalScope: host === "custom host" ? customScope : undefined,
    store: { load: async () => null, save, delete: async () => {} },
    profileStore: { load: async () => details, save: async () => {}, delete: async () => {} },
    createAuth: () => ({ beginLogin, completeLogin, cancelLogin: async () => {} }),
  });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.method !== "POST") return http.handler.fetch(request);
      const body = await request.json();
      if (host === "ChatGPT" && body.method === "tools/call" && identity) body.params._meta = {
        ...body.params._meta, "openai/subject": identity, "openai/organization": "demo-org", "openai/session": chat,
      };
      return http.handler.fetch(new Request(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(body) }));
    },
  });
  const client = new Client({ name: "sign-in-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.find(tool => tool.name === "meuhedet_sign_in")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(tool => tool.name === "meuhedet_sign_in_action")?._meta?.ui).toEqual({ visibility: ["app"] });
    const start = () => client.callTool({ name: "meuhedet_sign_in", arguments: { resumeRequest: true } });
    const started = await start();
    const flowId = started._meta?.flowId;
    expect(started._meta).toMatchObject({ hasSavedDetails: true, savedProfileOnly: true, resumeRequest: true });
    expect(JSON.stringify(started)).not.toContain(details.mobilePhoneNumber);
    expect(beginLogin).not.toHaveBeenCalled();
    const action = (action: string, fields = {}) => client.callTool({ name: "meuhedet_sign_in_action", arguments: { flowId, action, ...fields } });
    expect((await action("credentials", details)).isError).toBe(true);
    expect((await action("forget")).isError).toBe(true);
    chat = "other-chat";
    const busy = await start();
    expect(busy.isError).toBe(true);
    expect(busy._meta?.flowId).toBeUndefined();
    expect((await action("saved")).isError).toBe(true);
    chat = "demo-chat";
    expect((await action("saved")).structuredContent).toEqual({ state: "otp" });
    identity = "";
    expect((await action("otp", { code: "123456" })).isError).toBe(true);
    identity = "other-user";
    expect((await action("otp", { code: "123456" })).isError).toBe(true);
    expect(save).not.toHaveBeenCalled();
    identity = "demo-user";
    expect((await action("otp", { code: "123456" })).structuredContent).toEqual({ state: "complete" });
    await action("otp", { code: "123456" });
    expect(beginLogin).toHaveBeenCalledExactlyOnceWith(details);
    expect(completeLogin).toHaveBeenCalledExactlyOnceWith("demo-challenge", "123456");
    expect(save).toHaveBeenCalledExactlyOnceWith(session);
  } finally { await client.close(); http.close(); }
});

it("enrolls the first profile in an opted-in private instance and retains it for renewal", async () => {
  const details = { username: "123456789", mobilePhoneNumber: "0521234567" };
  const session = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as MeuhedetSession;
  let saved: MeuhedetSession | null = null;
  let profile: LoginDetails | null = null;
  const saveProfile = vi.fn(async (value: LoginDetails) => { profile = value; });
  const beginLogin = vi.fn(async () => ({ id: "example-challenge" }));
  const completeLogin = vi.fn(async () => session);
  const options = {
    savedProfileOnly: true,
    store: { load: async () => saved, save: async (value: MeuhedetSession) => { saved = value; }, delete: async () => { saved = null; } },
    profileStore: { load: async () => profile, save: saveProfile, delete: async () => { profile = null; } },
    createAuth: () => ({ beginLogin, completeLogin, cancelLogin: async () => {} }),
  };
  expect((await createSignInRuntime(options).start("owner-chat")).structuredContent)
    .toMatchObject({ error: { code: "SIGN_IN_PROFILE_REQUIRED" } });
  const runtime = createSignInRuntime({ ...options, allowInitialProfile: true });
  const started = await runtime.start("owner-chat");
  expect(started.structuredContent).toEqual({ state: "credentials" });
  expect(started._meta).toMatchObject({ hasSavedDetails: false });
  expect(started._meta?.savedProfileOnly).toBeUndefined();

  const flowId = started._meta?.flowId as string;
  expect((await runtime.act("other-chat", { flowId, action: "credentials", ...details })).isError).toBe(true);
  expect(beginLogin).not.toHaveBeenCalled();
  expect((await runtime.act("owner-chat", { flowId, action: "credentials", ...details })).structuredContent).toEqual({ state: "otp" });
  expect(saveProfile).not.toHaveBeenCalled();
  expect(saved).toBeNull();
  expect((await runtime.act("owner-chat", { flowId, action: "otp", code: "123456" })).structuredContent).toEqual({ state: "complete" });
  expect(saved).toEqual(session);
  expect(saveProfile).toHaveBeenCalledExactlyOnceWith(details);

  await options.store.delete();
  const renewed = await runtime.start("owner-chat");
  expect(renewed._meta).toMatchObject({ hasSavedDetails: true, savedProfileOnly: true });
  const nextId = renewed._meta?.flowId as string;
  expect((await runtime.act("owner-chat", { flowId: nextId, action: "forget" })).isError).toBe(true);
  expect((await runtime.act("owner-chat", { flowId: nextId, action: "credentials", ...details })).isError).toBe(true);
  expect((await runtime.act("owner-chat", { flowId: nextId, action: "saved" })).structuredContent).toEqual({ state: "otp" });
  expect(beginLogin).toHaveBeenCalledTimes(2);
});
