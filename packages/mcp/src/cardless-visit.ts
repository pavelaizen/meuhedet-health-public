import { randomUUID } from "node:crypto";
import { type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { renderCardlessVisit } from "@meuhedet/cards";
import { MeuhedetError } from "@meuhedet/core";
import * as z from "zod/v4";
import { cardBridge, cardLanguageInput, cardResourceMetadata, cardToolMetadata } from "./card-host";
import { profileInput, type PatientTarget } from "./patient-context";
import type { createAccountRuntime } from "./tools";

const resourceUri = "ui://meuhedet/cardless-visit-v2.html";
const actionName = "meuhedet_cardless_visit_action";
const mimeType = "text/html;profile=mcp-app";
const component = renderCardlessVisit(`
${cardBridge}
function connectCardlessVisit(render) {
  const { request, initialize, observeSize } = connectCard({
    render, timeoutMs: 30000, timeoutMessage: "Meuhedet request timed out.",
    failureMessage: "Meuhedet request failed."
  });
  return {
    async start(element) {
      await initialize("meuhedet-cardless-visit", "0.1.0");
      render(initialToolResult());
      observeSize(element);
    },
    issue(token) { return request("tools/call", { name: "${actionName}", arguments: { token } }); },
  };
}
`);

export interface CardlessRequest {
  scope: string;
  authenticatedAt: string;
  expiresAt: number;
  target?: PatientTarget;
}

export function createCardlessVisitRuntime(now: () => number = Date.now) {
  const pending = new Map<string, CardlessRequest>();
  function lookup(token: string, scope: string | undefined) {
    const request = pending.get(token);
    if (!request || request.scope !== scope || request.expiresAt <= now())
      throw new MeuhedetError("CARDLESS_REQUEST_UNAVAILABLE", "Open a new card in this chat.");
    return request;
  }
  return {
    prepare(scope: string, authenticatedAt: string, target?: PatientTarget) {
      for (const [token, request] of pending) if (request.expiresAt <= now()) pending.delete(token);
      if (pending.size >= 50) throw new MeuhedetError("CARDLESS_REQUEST_UNAVAILABLE", "Try again after an open card expires.");
      const token = randomUUID();
      pending.set(token, { scope, authenticatedAt, expiresAt: now() + 300_000, target });
      return token;
    },
    lookup,
    consume(token: string, scope: string | undefined, authenticatedAt: string) {
      if (lookup(token, scope).authenticatedAt !== authenticatedAt)
        throw new MeuhedetError("CARDLESS_REQUEST_UNAVAILABLE", "Open a new card in this chat.");
      pending.delete(token);
    },
    clear() { pending.clear(); },
  };
}

export function registerCardlessVisit(server: McpServer, runtime: ReturnType<typeof createCardlessVisitRuntime>, account: {
  readTool: ReturnType<typeof createAccountRuntime>["readTool"];
  approvalScope(ctx: ServerContext): string | undefined;
  familyProfiles: boolean;
}) {
  const instruction = "Tell the user to press the button in the private card. The confirmation code is shown only there.";
  for (const [index, uri] of [resourceUri, "ui://meuhedet/cardless-visit-v1.html"].entries()) {
    server.registerResource(index ? "meuhedet-cardless-visit-previous" : "meuhedet-cardless-visit", uri, { mimeType }, async () => ({
      contents: [{ uri, mimeType, text: component, _meta: cardResourceMetadata(instruction) }],
    }));
  }
  server.registerTool("meuhedet_cardless_visit", {
    description: "Open the private card for a temporary visit code (ביקור ללא כרטיס) for the signed-in member. It can be shown to the provider in place of the physical Meuhedet card and is valid until midnight in Israel. Opening the card issues nothing. " + instruction,
    inputSchema: z.object({ language: cardLanguageInput, profileRef: profileInput }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: cardToolMetadata(resourceUri),
  }, ({ language, profileRef }, ctx) => account.readTool(async (_client, session, target) => {
    if (account.familyProfiles && !profileRef)
      throw new MeuhedetError("PATIENT_PROFILE_REQUIRED", "Select a patient for the visit code.");
    const scope = account.approvalScope(ctx);
    if (!scope) throw new MeuhedetError("CARDLESS_SCOPE_UNAVAILABLE", "This host could not verify the chat context.");
    return { token: runtime.prepare(scope, session.authenticatedAt, target), patientName: target?.profile.name };
  }, ({ token, patientName }) => ({ content: [{ type: "text", text: instruction }], structuredContent: { state: "ready" },
    _meta: { token, ...(patientName ? { patientName } : {}), ...(language ? { language } : {}) } }), ctx.mcpReq.signal, { ctx, profileRef }));

  server.registerTool(actionName, {
    description: "Issue a temporary visit code from the private Meuhedet card.",
    inputSchema: z.object({ token: z.uuid() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    _meta: { ui: { visibility: ["app"] } },
  }, ({ token }, ctx) => {
    const scope = account.approvalScope(ctx);
    let request: CardlessRequest;
    try { request = runtime.lookup(token, scope); }
    catch {
      return { content: [{ type: "text", text: "Open a new card in this chat." }],
        structuredContent: { error: { code: "CARDLESS_REQUEST_UNAVAILABLE" } }, isError: true };
    }
    return account.readTool(async (client, session) => {
      runtime.consume(token, scope, session.authenticatedAt);
      if (!client.issueCardlessVisitCode)
        throw new MeuhedetError("CARDLESS_CODE_UNAVAILABLE", "The temporary visit code is unavailable.");
      return client.issueCardlessVisitCode();
    }, confirmationCode => ({
      content: [{ type: "text", text: "Meuhedet returned a code to the private card." }],
      structuredContent: { state: "issued" },
      _meta: { confirmationCode },
    } satisfies CallToolResult), ctx.mcpReq.signal, { ctx, profileRef: request.target?.profile.profileRef, expected: request.target });
  });
}
