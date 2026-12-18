import type { ServerContext } from "@modelcontextprotocol/server";

/** The private HTTP tunnel supplies these fields on behalf of ChatGPT. */
function chatGptScopeFields(ctx: ServerContext): string[] | undefined {
  const fields = ["openai/organization", "openai/subject", "openai/session"].map(key => ctx.mcpReq._meta?.[key]);
  if (!fields.every((value): value is string => typeof value === "string" && !!value && value.length <= 512))
    return undefined;
  return fields;
}

export function chatGptApprovalScope(ctx: ServerContext): string | undefined {
  const fields = chatGptScopeFields(ctx);
  return fields && JSON.stringify(fields);
}

export function chatGptSignInOwner(ctx: ServerContext): string | undefined {
  const fields = chatGptScopeFields(ctx);
  return fields && JSON.stringify(fields.slice(0, 2));
}

export const chatGptTemplate = (uri: string) => ({ "openai/outputTemplate": uri });
export const chatGptDescription = (text: string) => ({ "openai/widgetDescription": text });

// Optional host extensions. The MCP Apps message protocol works without this global.
export const chatGptWidget = `
function initialToolResult() {
  return window.openai?.toolResponseMetadata?.mcp_tool_result;
}
function savedCardState() {
  return window.openai?.widgetState?.privateContent;
}
function saveCardState(privateContent) {
  try { window.openai?.setWidgetState?.({ privateContent }); }
  catch { /* The current view still displays the result. */ }
}
`;
