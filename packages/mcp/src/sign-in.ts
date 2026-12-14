import { cardLanguageInput, cardResourceMetadata, cardToolMetadata } from "./card-host";
import { randomUUID } from "node:crypto";
import type { McpServer, CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import { MeuhedetAuth, MeuhedetError, type MeuhedetSession } from "@meuhedet/core";
import { configDirectory, FileSessionStore, type SessionStore } from "@meuhedet/cli/store";
import { join } from "node:path";
import * as z from "zod/v4";
import type { PatientReadIntent } from "./patient-context";
import { signInComponent } from "./sign-in-component";

const RESOURCE = "ui://meuhedet/sign-in-v6.html";
const PREVIOUS_RESOURCES = ["ui://meuhedet/sign-in-v5.html", "ui://meuhedet/sign-in-v4.html", "ui://meuhedet/sign-in-v3.html", "ui://meuhedet/sign-in-v2.html"];
const LIFETIME_MS = 10 * 60_000;
const loginDetails = z.object({ username: z.string().regex(/^\d{5,9}$/), mobilePhoneNumber: z.string().regex(/^05\d{8}$/) }).strict();
const resumeIdInput = z.uuid().optional();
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
  enrolling: boolean;
  resumeRequest: boolean;
  resumeIntent?: PatientReadIntent;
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
  resolveResume?: (scope: string, id?: string) => PatientReadIntent | undefined;
  allowInitialProfile?: boolean;
  onSessionSaved?: () => void;
}) {
  const now = options.now ?? Date.now;
  const profileStore = options.profileStore ?? new FileSessionStore<LoginDetails>(join(configDirectory(), "sign-in-profile.json"));
  let flow: SignInFlow | undefined;
  function result(state: State, code?: string, current?: SignInFlow): CallToolResult {
    const value = { state, ...(code ? { error: { code } } : {}) };
    const includeFlow = current && (["credentials", "otp", "working"].includes(state) ||
      (state === "complete" && current.resumeRequest && now() < current.expiresAt));
    return {
      content: [{ type: "text", text: JSON.stringify(value) }],
      structuredContent: value,
      ...(includeFlow ? { _meta: {
        flowId: current.id, hasSavedDetails: !!current.savedDetails, resumeRequest: current.resumeRequest,
        ...(current.resumeIntent ? { resumeIntent: current.resumeIntent } : {}),
        ...(options.resolveResume ? { requireResumeIntent: true } : {}),
        ...(options.savedProfileOnly && !current.enrolling ? { savedProfileOnly: true } : {}),
      } } : options.resolveResume ? { _meta: { requireResumeIntent: true } } : {}),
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
  async function start(scope: string | undefined, resumeRequest = false, resumeId?: string) {
    if (!scope) return result("failed", "SIGN_IN_SCOPE_UNAVAILABLE");
    try {
      await expire();
      if (await options.store.load()) return result("complete");
      if (flow && ["credentials", "otp", "working"].includes(flow.state)) {
        if (flow.scope !== scope) return result("failed", "SIGN_IN_IN_PROGRESS");
        if (!options.resolveResume) flow.resumeRequest = resumeRequest;
        else if (!flow.resumeIntent && resumeRequest) {
          flow.resumeIntent = options.resolveResume(scope, resumeId);
          flow.resumeRequest = !!flow.resumeIntent;
        }
        return result(flow.state, undefined, flow);
      }
      const saved = await profileStore.load();
      const enrolling = !saved && options.savedProfileOnly === true && options.allowInitialProfile === true;
      if (options.savedProfileOnly && !saved && !enrolling) return result("failed", "SIGN_IN_PROFILE_REQUIRED");
      const resumeIntent = resumeRequest ? options.resolveResume?.(scope, resumeId) : undefined;
      const shouldResume = resumeRequest && (!options.resolveResume || !!resumeIntent);
      flow = { id: randomUUID(), scope, enrolling, resumeRequest: shouldResume, resumeIntent, state: "credentials", expiresAt: now() + LIFETIME_MS,
        auth: options.createAuth?.() ?? new MeuhedetAuth(), savedDetails: saved ? loginDetails.parse(saved) : undefined };
      return result(flow.state, undefined, flow);
    } catch { return result("failed", "SIGN_IN_UNAVAILABLE"); }
  }
  async function act(scope: string | undefined, { flowId, action, username, mobilePhoneNumber, code }: z.infer<typeof actionInput>) {
    await expire();
    if (!flow || flow.id !== flowId || !scope || flow.scope !== scope) return result("failed", "SIGN_IN_FLOW_UNAVAILABLE");
    const current = flow;
    if (options.savedProfileOnly && (action === "forget" ||
      !current.enrolling && (action === "credentials" || username || mobilePhoneNumber)))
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
        if (current.enrolling && await profileStore.load()) throw new MeuhedetError(
          "SIGN_IN_PROFILE_EXISTS", "A profile was already enrolled.",
        );
        if (!options.savedProfileOnly || current.enrolling) await profileStore.save(current.details!);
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
  const mimeType = "text/html;profile=mcp-app";
  for (const [index, uri] of [RESOURCE, ...PREVIOUS_RESOURCES].entries()) {
    server.registerResource(index === 0 ? "meuhedet-sign-in" : "meuhedet-sign-in-previous-" + index, uri, { mimeType }, async () => ({
      contents: [{ uri, mimeType, text: signInComponent, _meta: cardResourceMetadata() }],
    }));
  }
  server.registerTool("meuhedet_sign_in", {
    description: "Open the private Meuhedet sign-in card in the current chat. Pass resumeRequest=true when a pending user request was blocked by authentication, and include its resumeId when returned. A missing resumeId can only use one matching continuation in this chat. For sign-in alone omit both. Opening the card sends no SMS. The user requests a code and enters it in the card. Never ask for an SMS code in a chat message or call the app-only action tool.",
    inputSchema: z.object({ resumeRequest: z.boolean().optional(), resumeId: resumeIdInput, language: cardLanguageInput }).strict(),
    annotations: { readOnlyHint: runtime.savedProfileOnly === true, destructiveHint: false, openWorldHint: false },
    _meta: cardToolMetadata(RESOURCE),
  }, ({ resumeRequest, resumeId, language }, ctx) => options.serialize(async () => {
    const result = await runtime.start(options.scope(ctx), resumeRequest ?? !!resumeId, resumeId);
    return language ? { ...result, _meta: { ...result._meta, language } } : result;
  }));
  server.registerTool("meuhedet_sign_in_action", {
    description: "Private action for the Meuhedet sign-in card. Available only to the app.",
    inputSchema: actionInput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    _meta: { ui: { visibility: ["app"] } },
  }, (input, ctx) => options.serialize(() => runtime.act(options.scope(ctx), input)));
}
