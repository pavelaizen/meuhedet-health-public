import type { ServerContext } from "@modelcontextprotocol/server";

/** The private HTTP tunnel supplies these fields on behalf of ChatGPT. */
export function chatGptApprovalScope(ctx: ServerContext): string | undefined {
  const fields = ["openai/organization", "openai/subject", "openai/session"].map(key => ctx.mcpReq._meta?.[key]);
  if (fields.some(value => typeof value !== "string" || !value || value.length > 512)) return undefined;
  return JSON.stringify(fields);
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
