import { renderAppointmentCard, type AppointmentAction } from "@meuhedet/cards";
import { cardBridge } from "./card-host";

const tokenKeys = {
  appointment: "bookingCardToken",
  reschedule: "rescheduleCardToken",
  cancellation: "cancellationCardToken",
};

export function appointmentCard(action: AppointmentAction) {
  const tool = `meuhedet_confirm_${action}_card`;
  const tokenKey = tokenKeys[action];
  const hostScript = `
${cardBridge}
function connectAppointmentCard({ render, showPreparationStatus, teardown }) {
  let receivedResult = false, stopped = false, resultTimer;
  function present(result) {
    if (stopped || !result) return;
    receivedResult = true;
    clearTimeout(resultTimer);
    const data = result.structuredContent;
    const language = data?.language ?? window.openai?.toolInput?.language;
    if (data?.confirmationMode === "card") {
      const details = result._meta?.appointmentCard ?? data;
      if (details?.review) render({ ...details, approvalToken: result._meta?.[${JSON.stringify(tokenKey)}] });
      else showPreparationStatus("missing", language);
    } else if (data?.confirmationMode === "form" || (!data?.confirmationMode && data?.proposalId && data?.review)) {
      showPreparationStatus("form", language);
    } else if (data?.blocked) {
      showPreparationStatus("blocked", language);
    } else {
      const code = data?.error?.code;
      const messages = {
        APPOINTMENT_SLOT_UNAVAILABLE: "slotUnavailable",
        APPOINTMENT_ALREADY_PRESENT: "alreadyBooked",
        REAUTHENTICATION_REQUIRED: "signIn",
        NOT_AUTHENTICATED: "signIn",
      };
      showPreparationStatus(Object.hasOwn(messages, code) ? messages[code] : "failed", language);
    }
  }
  const { request, initialize, observeSize } = connectCard({ render: present,
    teardown() { stopped = true; clearTimeout(resultTimer); teardown(); },
    timeoutMs: 90000, timeoutMessage: "Timeout", failureMessage: "Host request failed" });
  return {
    savedState: savedCardState, saveState: saveCardState,
    async start(element, ready) {
      if (window.parent === window) { showPreparationStatus("disconnected"); return; }
      const result = await initialize("meuhedet-${action}", "1.0.0");
      if (stopped) return;
      ready(!!result?.hostCapabilities?.downloadFile);
      observeSize(element);
      if (receivedResult) return;
      const saved = initialToolResult();
      const output = window.openai?.toolOutput;
      if (saved) present(saved);
      else if (output) present({ structuredContent: output });
      else {
        const language = window.openai?.toolInput?.language;
        showPreparationStatus("waiting", language);
        resultTimer = setTimeout(() => showPreparationStatus("missing", language), 10_000);
      }
    },
    async confirm(args) {
      const result = await request("tools/call", { name: ${JSON.stringify(tool)}, arguments: args });
      return { ...result?.structuredContent, replacementCard: result?._meta?.replacementCard };
    },
    reportOutcome(state, text, resumeId) {
      const instruction = state === "sign_in_required"
        ? " Open meuhedet_sign_in with resumeRequest=true, passing resumeId if present. Verify the calendar after sign-in before requesting a new confirmation."
        : "";
      return request("ui/update-model-context", {
        content: [{ type: "text", text: "Meuhedet confirmation card: " + text + instruction }],
        structuredContent: { meuhedetConfirmationOutcome: state, ...(resumeId ? { resumeId } : {}) },
      });
    },
    async sendMessage(text) {
      const result = await request("ui/message", { role: "user", content: [{ type: "text", text }] });
      if (result?.isError) throw new Error("Message declined");
    },
    async downloadCalendar(text) {
      const result = await request("ui/download-file", { contents: [{ type: "resource",
        resource: { uri: "file:///appointment.ics", mimeType: "text/calendar", text } }] });
      if (result?.isError) throw new Error("Download declined");
    },
  };
}
`;
  return { uri: `ui://meuhedet/${action}-v6.html`,
    previousUris: [5, 4, 3, 2, 1].map(version => `ui://meuhedet/${action}-v${version}.html`), tool, tokenKey, markup: renderAppointmentCard(action, hostScript) };
}
