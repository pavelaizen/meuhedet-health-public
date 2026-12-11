import { randomUUID } from "node:crypto";
import { type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { renderCardlessVisit } from "@meuhedet/cards";
import { MeuhedetError } from "@meuhedet/core";
import * as z from "zod/v4";
import { cardBridge, cardLanguageInput, cardResourceMetadata, cardToolMetadata } from "./card-host";
import type { createAccountRuntime } from "./tools";

const resourceUri = "ui://meuhedet/cardless-visit-v1.html";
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

export function createCardlessVisitRuntime(now: () => number = Date.now) {
  let pending: { token: string; scope: string; authenticatedAt: string; expiresAt: number } | undefined;
  return {
    prepare(scope: string, authenticatedAt: string) {
      pending = { token: randomUUID(), scope, authenticatedAt, expiresAt: now() + 300_000 };
      return pending.token;
    },
    consume(token: string, scope: string | undefined, authenticatedAt: string) {
      if (!pending || pending.token !== token || pending.scope !== scope ||
          pending.authenticatedAt !== authenticatedAt || pending.expiresAt <= now())
        throw new MeuhedetError("CARDLESS_REQUEST_UNAVAILABLE", "Open a new card in this chat.");
      pending = undefined;
    },
    clear() { pending = undefined; },
  };
}

export function registerCardlessVisit(server: McpServer, runtime: ReturnType<typeof createCardlessVisitRuntime>, account: {
  readTool: ReturnType<typeof createAccountRuntime>["readTool"];
  approvalScope(ctx: ServerContext): string | undefined;
}) {
  const instruction = "Tell the user to press the button in the private card. The confirmation code is shown only there.";
  server.registerResource("meuhedet-cardless-visit", resourceUri, { mimeType }, async () => ({
    contents: [{ uri: resourceUri, mimeType, text: component, _meta: cardResourceMetadata(instruction) }],
  }));
  server.registerTool("meuhedet_cardless_visit", {
    description: "Open the private card for a temporary visit code (ביקור ללא כרטיס) for the signed-in member. It can be shown to the provider in place of the physical Meuhedet card and is valid until midnight in Israel. Opening the card issues nothing. " + instruction,
    inputSchema: z.object({ language: cardLanguageInput }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: cardToolMetadata(resourceUri),
  }, ({ language }, ctx) => account.readTool(async (_client, session) => {
    const scope = account.approvalScope(ctx);
    if (!scope) throw new MeuhedetError("CARDLESS_SCOPE_UNAVAILABLE", "This host could not verify the chat context.");
    return runtime.prepare(scope, session.authenticatedAt);
  }, token => ({ content: [{ type: "text", text: instruction }], structuredContent: { state: "ready" },
    _meta: { token, ...(language ? { language } : {}) } })));

  server.registerTool(actionName, {
    description: "Issue a temporary visit code from the private Meuhedet card.",
    inputSchema: z.object({ token: z.uuid() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    _meta: { ui: { visibility: ["app"] } },
  }, ({ token }, ctx) => account.readTool(async (client, session) => {
    runtime.consume(token, account.approvalScope(ctx), session.authenticatedAt);
    if (!client.issueCardlessVisitCode)
      throw new MeuhedetError("CARDLESS_CODE_UNAVAILABLE", "The temporary visit code is unavailable.");
    return client.issueCardlessVisitCode();
  }, confirmationCode => ({
    content: [{ type: "text", text: "Meuhedet returned a code to the private card." }],
    structuredContent: { state: "issued" },
    _meta: { confirmationCode },
  } satisfies CallToolResult)));
}
