import { randomUUID } from "node:crypto";
import type { McpServer, CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import { MeuhedetAuth, MeuhedetError, type MeuhedetSession } from "@meuhedet/core";
import { configDirectory, FileSessionStore, type SessionStore } from "@meuhedet/cli/store";
import { join } from "node:path";
import * as z from "zod/v4";
import { signInComponent } from "./sign-in-component";

const RESOURCE = "ui://meuhedet/sign-in-v2.html";
const LIFETIME_MS = 10 * 60_000;
const loginDetails = z.object({ username: z.string().regex(/^\d{5,9}$/), mobilePhoneNumber: z.string().regex(/^05\d{8}$/) }).strict();
const actionInput = loginDetails.partial().extend({
  flowId: z.string().uuid(), action: z.enum(["credentials", "saved", "forget", "otp", "state", "cancel"]),
  code: z.string().regex(/^\d{4,8}$/).optional(),
}).strict();
export type LoginDetails = z.infer<typeof loginDetails>;
type State = "credentials" | "otp" | "working" | "complete" | "cancelled" | "expired" | "failed";
interface SignInFlow {
  id: string;
  scope: string;
  state: State;
  expiresAt: number;
  auth: SignInAuth;
  challengeId?: string;
  details?: LoginDetails;
  savedDetails?: LoginDetails;
  errorCode?: string;
}
export interface SignInAuth {
  beginLogin(details: { username: string; mobilePhoneNumber: string }): Promise<{ id: string }>;
  completeLogin(id: string, code: string): Promise<MeuhedetSession>;
  cancelLogin(): Promise<void>;
}
export function createSignInRuntime(options: {
  store: SessionStore<MeuhedetSession>;
  profileStore?: SessionStore<LoginDetails>;
  createAuth?: () => SignInAuth;
  now?: () => number;
  savedProfileOnly?: boolean;
  onSessionSaved?: () => void;
}) {
  const now = options.now ?? Date.now;
  const profileStore = options.profileStore ?? new FileSessionStore<LoginDetails>(join(configDirectory(), "sign-in-profile.json"));
  let flow: SignInFlow | undefined;
  function result(state: State, code?: string, current?: SignInFlow): CallToolResult {
    const value = { state, ...(code ? { error: { code } } : {}) };
    return {
      content: [{ type: "text", text: JSON.stringify(value) }],
      structuredContent: value,
      ...(current && ["credentials", "otp", "working"].includes(state) ? { _meta: {
        flowId: current.id, hasSavedDetails: !!current.savedDetails,
        ...(options.savedProfileOnly ? { savedProfileOnly: true } : {}),
      } } : {}),
      ...(code ? { isError: true } : {}),
    };
  }
  async function expire() {
    if (flow && now() >= flow.expiresAt && ["credentials", "otp", "working"].includes(flow.state)) {
      flow.state = "expired";
      flow.challengeId = undefined;
      flow.details = undefined;
      flow.savedDetails = undefined;
      await flow.auth.cancelLogin().catch(() => undefined);
    }
  }
  async function start(scope: string | undefined) {
    if (!scope) return result("failed", "SIGN_IN_SCOPE_UNAVAILABLE");
    try {
      await expire();
      if (await options.store.load()) return result("complete");
      if (flow && ["credentials", "otp", "working"].includes(flow.state))
        return flow.scope === scope ? result(flow.state, undefined, flow) : result("failed", "SIGN_IN_IN_PROGRESS");
      const saved = await profileStore.load();
      if (!saved && options.savedProfileOnly) return result("failed", "SIGN_IN_PROFILE_REQUIRED");
      flow = { id: randomUUID(), scope, state: "credentials", expiresAt: now() + LIFETIME_MS,
        auth: options.createAuth?.() ?? new MeuhedetAuth(), savedDetails: saved ? loginDetails.parse(saved) : undefined };
      return result(flow.state, undefined, flow);
    } catch { return result("failed", "SIGN_IN_UNAVAILABLE"); }
  }
  async function act(scope: string | undefined, { flowId, action, username, mobilePhoneNumber, code }: z.infer<typeof actionInput>) {
    await expire();
    if (!flow || flow.id !== flowId || !scope || flow.scope !== scope) return result("failed", "SIGN_IN_FLOW_UNAVAILABLE");
    const current = flow;
    if (options.savedProfileOnly && (action === "credentials" || action === "forget" || username || mobilePhoneNumber))
      return result(current.state, "SIGN_IN_SAVED_PROFILE_ONLY", current);
    if (action === "state") return result(current.state, current.errorCode, current);
    if (["complete", "cancelled", "expired", "failed"].includes(current.state)) return result(current.state);
    if (current.state === "working") return result("working", "SIGN_IN_IN_PROGRESS", current);
    if (action === "forget") {
      if (current.state !== "credentials" || username || mobilePhoneNumber || code) return result(current.state, "INVALID_SIGN_IN_STEP", current);
      try {
        await profileStore.delete();
        current.savedDetails = undefined;
        return result(current.state, undefined, current);
      } catch { return result(current.state, "PROFILE_STORE_UNAVAILABLE", current); }
    }
    if (action === "cancel") {
      current.state = "cancelled";
      current.challengeId = undefined;
      current.details = undefined;
      current.savedDetails = undefined;
      await current.auth.cancelLogin().catch(() => undefined);
      return result(current.state);
    }
    const valid = action === "saved" ? current.state === "credentials" && current.savedDetails && !username && !mobilePhoneNumber && !code
      : action === "credentials" ? current.state === "credentials" && username && mobilePhoneNumber && !code
      : current.state === "otp" && code && !username && !mobilePhoneNumber;
    if (!valid) return result(current.state, "INVALID_SIGN_IN_STEP", current);
    current.state = "working";
    try {
      if (action === "credentials" || action === "saved") {
        const details = action === "saved" ? current.savedDetails! : { username: username!, mobilePhoneNumber: mobilePhoneNumber! };
        const challenge = await current.auth.beginLogin(details);
        await expire();
        if (current.state !== "working") return result(current.state);
        current.challengeId = challenge.id;
        current.details = details;
        current.state = "otp";
      } else {
        const session = await current.auth.completeLogin(current.challengeId!, code!);
        await expire();
        if (current.state !== "working") return result(current.state);
        if (!options.savedProfileOnly) await profileStore.save(current.details!);
        await options.store.save(session);
        options.onSessionSaved?.();
        current.challengeId = undefined;
        current.details = undefined;
        current.savedDetails = undefined;
        current.state = "complete";
      }
      return result(current.state, undefined, current);
    } catch (error) {
      current.state = "failed";
      current.errorCode = error instanceof MeuhedetError ? error.code : "SIGN_IN_FAILED";
      current.challengeId = undefined;
      current.details = undefined;
      current.savedDetails = undefined;
      await current.auth.cancelLogin().catch(() => undefined);
      return result("failed", current.errorCode);
    }
  }
  return { start, act, savedProfileOnly: options.savedProfileOnly };
}

export function registerSignIn(server: McpServer, runtime: ReturnType<typeof createSignInRuntime>, options: {
  scope(ctx: ServerContext): string | undefined;
  serialize<T>(work: () => Promise<T>): Promise<T>;
}) {
  server.registerResource("meuhedet-sign-in", RESOURCE, { mimeType: "text/html;profile=mcp-app" }, async () => ({
    contents: [{ uri: RESOURCE, mimeType: "text/html;profile=mcp-app", text: signInComponent,
      _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } } }],
  }));
  server.registerTool("meuhedet_sign_in", {
    description: "Open the private Meuhedet sign-in card in the current chat. Opening the card sends no SMS. The user requests a code and enters it in the card. Never ask for an SMS code in a chat message or call the app-only action tool.",
    inputSchema: z.object({}).strict(),
    annotations: { readOnlyHint: runtime.savedProfileOnly === true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: RESOURCE }, "openai/outputTemplate": RESOURCE },
  }, (_, ctx) => options.serialize(() => runtime.start(options.scope(ctx))));
  server.registerTool("meuhedet_sign_in_action", {
    description: "Private action for the Meuhedet sign-in card. Available only to the app.",
    inputSchema: actionInput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    _meta: { ui: { visibility: ["app"] } },
  }, (input, ctx) => options.serialize(() => runtime.act(options.scope(ctx), input)));
}
