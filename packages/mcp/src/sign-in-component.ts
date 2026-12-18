import { renderSignInCard } from "@meuhedet/cards";
import { cardBridge } from "./card-host";

export const signInComponent = renderSignInCard(`
${cardBridge}
function connectSignInCard(render) {
  let receivedResult = false, renderVersion = 0, finishedViewId, stopped = false;
  function view(result) {
    if (!result?.structuredContent) return;
    return { state: result.structuredContent.state, error: result.structuredContent.error,
      flowId: result._meta?.flowId, viewId: result._meta?.viewId, hasSavedDetails: result._meta?.hasSavedDetails,
      savedProfileOnly: result._meta?.savedProfileOnly, resumeRequest: result._meta?.resumeRequest,
      requireResumeIntent: result._meta?.requireResumeIntent, resumeIntent: result._meta?.resumeIntent,
      language: result._meta?.language };
  }
  async function show(result) {
    const initial = view(result);
    if (stopped || !initial) return;
    const version = ++renderVersion;
    if (initial.viewId && (finishedViewId === initial.viewId || savedCardState()?.signInCompleted === initial.viewId)) {
      render({ state: "complete", language: initial.language }, true);
      return;
    }
    if (!["credentials", "otp", "working"].includes(initial.state)) {
      render(initial, true);
      return;
    }
    // On remount, the original tool result can still describe the initial form.
    let current;
    try { if (initial.flowId) current = await act({ flowId: initial.flowId, action: "state" }); }
    catch { /* A disconnected card must not reopen an unverified SMS form. */ }
    if (version === renderVersion)
      render({ state: "failed", ...current, language: initial.language, viewId: current?.viewId ?? initial.viewId }, true);
  }
  const { request, initialize, observeSize, requestTeardown } = connectCard({
    render(result) { receivedResult = true; void show(result); },
    teardown() { stopped = true; ++renderVersion; },
    timeoutMs: 45000, timeoutMessage: "The sign-in connection timed out. Ask your agent to check the local client.",
    failureMessage: "The chat could not return the sign-in result" });
  async function act(args) {
    if (args.action === "state")
      return view(await request("tools/call", { name: "meuhedet_sign_in_status", arguments: { flowId: args.flowId } }));
    return view(await request("tools/call", { name: "meuhedet_sign_in_action", arguments: args }));
  }
  return {
    async start(element) {
      await initialize("meuhedet-sign-in", "0.1.0");
      observeSize(element);
      if (!receivedResult) await show(initialToolResult());
    },
    async resume(text) {
      const result = await request("ui/message", { role: "user", content: [{
        type: "text",
        text,
      }] });
      if (result?.isError) throw new Error("The chat declined the follow-up.");
    },
    act,
    finish(viewId) {
      ++renderVersion;
      if (viewId) {
        finishedViewId = viewId;
        saveCardState({ signInCompleted: viewId });
      }
      try {
        if (typeof window.openai?.requestClose === "function")
          void Promise.resolve(window.openai.requestClose()).catch(requestTeardown);
        else requestTeardown();
      } catch { requestTeardown(); }
    },
  };
}
`);
