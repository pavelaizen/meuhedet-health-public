import { serveStdio, type ServeStdioOptions, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import { createAccountRuntime, createMeuhedetMcpServer, type McpOptions } from "./tools";
export function startLocalMcp(options: McpOptions = {}, transport?: ServeStdioOptions["transport"]): StdioServerHandle {
  const account = createAccountRuntime(options);
  const handle = serveStdio(() => createMeuhedetMcpServer(options, account), {
    transport,
    onerror: () => process.stderr.write("Meuhedet MCP transport error.\n"),
  });
  return { close() { account.close(); return handle.close(); } };
}
