import { startLocalMcp } from "./stdio";
import { serveMeuhedetHttpMcp } from "./http";

export const MCP_USAGE = "Usage: meuhedet-health mcp [--read-only | --reschedule-preview | --reschedule | --reschedule-http]\n";

/** A stdio server owns stdout until its client disconnects. */
export function awaitStdioShutdown(
  handle: { close(): Promise<void> },
  input: NodeJS.EventEmitter | null = process.stdin,
): Promise<number> {
  return new Promise(resolve => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      input?.off("end", stop);
      input?.off("close", stop);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      void handle.close().then(() => resolve(0), () => resolve(1));
    };
    input?.once("end", stop);
    input?.once("close", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

export async function runMcp(args: string[]): Promise<number> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    process.stdout.write(`${MCP_USAGE}Use --reschedule-preview to check a transfer without changing it. --reschedule adds transfers requiring an MCP host with human approval forms. Authenticate with the private CLI.\n`);
    return 0;
  }
  if (args.length === 1 && args[0] === "--reschedule-http") {
    const familyProfiles = process.env.MEUHEDET_HTTP_FAMILY_PROFILES;
    try {
      return await awaitStdioShutdown(await serveMeuhedetHttpMcp("/run/tunnel/meuhedet-mcp.sock", {
        familyProfiles: familyProfiles === undefined ? undefined : familyProfiles === "1",
        allowNewAppointments: process.env.MEUHEDET_HTTP_BOOKING === "1",
        allowReschedule: process.env.MEUHEDET_HTTP_RESCHEDULE === "1",
        rescheduleCard: process.env.MEUHEDET_HTTP_RESCHEDULE_CARD === "1",
        appointmentCards: process.env.MEUHEDET_HTTP_APPOINTMENT_CARDS === "1",
        inChatSignIn: process.env.MEUHEDET_HTTP_SIGN_IN === "1",
        allowInitialSignInProfile: process.env.MEUHEDET_HTTP_SIGN_IN_ALLOW_ENROLLMENT === "1",
        allowCancellation: process.env.MEUHEDET_HTTP_CANCELLATION === "1",
        keepSessionAlive: process.env.MEUHEDET_SESSION_KEEPALIVE === "1",
      }), null);
    } catch {
      process.stderr.write("Could not start the private Meuhedet MCP socket.\n");
      return 1;
    }
  }
  const allowReschedule = args.length === 1 && args[0] === "--reschedule";
  const previewReschedule = args.length === 1 && args[0] === "--reschedule-preview";
  const readOnly = allowReschedule || previewReschedule || args.length === 1 && args[0] === "--read-only";
  if (args.length && !readOnly) {
    process.stderr.write(MCP_USAGE);
    return 2;
  }
  return await awaitStdioShutdown(startLocalMcp({ readOnly, allowReschedule, previewReschedule,
    keepSessionAlive: readOnly && process.env.MEUHEDET_SESSION_KEEPALIVE === "1" }));
}
