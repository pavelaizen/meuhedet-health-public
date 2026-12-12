import { renderSignInCard } from "@meuhedet/cards";
import { cardBridge } from "./card-host";

export const signInComponent = renderSignInCard(`
${cardBridge}
function connectSignInCard(render) {
  function view(result) {
    if (!result?.structuredContent) return;
    return { state: result.structuredContent.state, error: result.structuredContent.error,
      flowId: result._meta?.flowId, hasSavedDetails: result._meta?.hasSavedDetails,
      savedProfileOnly: result._meta?.savedProfileOnly, resumeRequest: result._meta?.resumeRequest,
      requireResumeIntent: result._meta?.requireResumeIntent, resumeIntent: result._meta?.resumeIntent,
      language: result._meta?.language };
  }
  const { request, initialize, observeSize } = connectCard({ render: result => render(view(result), true),
    timeoutMs: 45000, timeoutMessage: "The sign-in connection timed out. Ask your agent to check the local client.",
    failureMessage: "The chat could not return the sign-in result" });
  return {
    async start(element) {
      await initialize("meuhedet-sign-in", "0.1.0");
      render(view(initialToolResult()), true);
      observeSize(element);
    },
    async resume(text) {
      const result = await request("ui/message", { role: "user", content: [{
        type: "text",
        text,
      }] });
      if (result?.isError) throw new Error("The chat declined the follow-up.");
    },
    async act(args) {
      return view(await request("tools/call", { name: "meuhedet_sign_in_action", arguments: args }));
    },
  };
}
`);
