import { renderSignInCard } from "@meuhedet/cards";
import { cardBridge } from "./card-host";

export const signInComponent = renderSignInCard(`
${cardBridge}
function connectSignInCard(render) {
  function view(result) {
    if (!result?.structuredContent) return;
    return { state: result.structuredContent.state, error: result.structuredContent.error,
      flowId: result._meta?.flowId, hasSavedDetails: result._meta?.hasSavedDetails,
      savedProfileOnly: result._meta?.savedProfileOnly };
  }
  const { request, initialize, observeSize } = connectCard({ render: result => render(view(result)),
    timeoutMs: 45000, timeoutMessage: "The sign-in connection timed out. Ask your agent to check the local client.",
    failureMessage: "The chat could not return the sign-in result" });
  return {
    async start(element) {
      await initialize("meuhedet-sign-in", "0.1.0");
      render(view(initialToolResult()));
      observeSize(element);
    },
    async act(args) {
      return view(await request("tools/call", { name: "meuhedet_sign_in_action", arguments: args }));
    },
  };
}
`);
