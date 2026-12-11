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
function connectAppointmentCard({ render, teardown }) {
  function present(result) {
    if (result?.structuredContent?.confirmationMode !== "card") return;
    const details = result._meta?.appointmentCard ?? result.structuredContent;
    render({ ...details, approvalToken: result._meta?.[${JSON.stringify(tokenKey)}] });
  }
  const { request, initialize, observeSize } = connectCard({ render: present, teardown,
    timeoutMs: 90000, timeoutMessage: "Timeout", failureMessage: "Host request failed" });
  return {
    savedState: savedCardState, saveState: saveCardState,
    async start(element, ready) {
      if (window.parent === window) return;
      let result;
      try { result = await initialize("meuhedet-${action}", "1.0.0"); }
      catch (error) {
        if (initialToolResult()?.structuredContent?.confirmationMode === "card") throw error;
        return;
      }
      ready(!!result?.hostCapabilities?.downloadFile);
      const saved = initialToolResult();
      if (saved?._meta?.[${JSON.stringify(tokenKey)}]) present(saved);
      observeSize(element);
    },
    async confirm(args) {
      const result = await request("tools/call", { name: ${JSON.stringify(tool)}, arguments: args });
      return { ...result?.structuredContent, replacementCard: result?._meta?.replacementCard };
    },
    reportOutcome(state, text) {
      return request("ui/update-model-context", {
        content: [{ type: "text", text: "Meuhedet confirmation card: " + text }],
        structuredContent: { meuhedetConfirmationOutcome: state },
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
  return { uri: `ui://meuhedet/${action}-v3.html`, v2Uri: `ui://meuhedet/${action}-v2.html`,
    previousUri: `ui://meuhedet/${action}-v1.html`, tool, tokenKey, markup: renderAppointmentCard(action, hostScript) };
}
