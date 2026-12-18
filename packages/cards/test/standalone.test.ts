import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { renderAppointmentCard, renderSignInCard, type AppointmentView, type ConnectAppointmentCard, type ConnectSignInCard } from "../src/index";

function mount(markup: string, adapter: object) {
  const elements = new Map<string, { hidden: boolean; textContent: string; disabled: boolean }>();
  const handlers = new Map<string, (event: { isTrusted: boolean; preventDefault(): void }) => Promise<void>>();
  function getElementById(id: string) {
    if (!elements.has(id)) elements.set(id, {
      hidden: new RegExp(`id="${id}"[^>]*\\shidden(?:\\s|>)`).test(markup), textContent: "", disabled: false,
      ...{ addEventListener(event: string, fn: never) { handlers.set(id + ":" + event, fn); },
        focus() {}, reset() {}, replaceChildren() {} },
    });
    return elements.get(id)!;
  }
  const script = markup.match(/<script>([\s\S]*)<\/script>/)![1];
  runInNewContext(script, { adapter, document: { getElementById }, setTimeout, clearTimeout,
    FormData: class { *[Symbol.iterator]() { yield ["code", "123456"]; } } });
  return { element: getElementById, perform: (event: string) => handlers.get(event)!({ isTrusted: true, preventDefault() {} }) };
}

it.each([["appointment", "booked"], ["reschedule", "rescheduled"], ["cancellation", "cancelled"]] as const)(
  "handles %s without a chat or an MCP runtime", async (action, state) => {
    const confirm = vi.fn(async () => ({ state }));
    const adapter: ConnectAppointmentCard = ({ render }) => ({
      async start(_element, ready) {
        ready(false);
        render({ proposalId: "example", approvalToken: "fixture", expiresAt: new Date(Date.now() + 60_000).toISOString(),
          review: { doctor: "Example doctor", clinic: "Example clinic" } });
      },
      confirm, savedState: () => undefined, saveState() {}, async reportOutcome() {}, async sendMessage() {}, async downloadCalendar() {},
    });
    const view = mount(renderAppointmentCard(action, "const connectAppointmentCard = adapter;"), adapter);
    expect(confirm).not.toHaveBeenCalled();
    await view.perform("confirm:click");
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ proposalId: "example", approvalToken: "fixture" });
    expect(view.element("confirm")).toMatchObject({ hidden: true, disabled: true });
    expect(view.element("status").textContent).toContain("Meuhedet");
  });

it("restores the replacement and offers the calendar only after both confirmations", async () => {
  const first: AppointmentView = { proposalId: "booking", approvalToken: "booking-token", language: "en",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    review: { doctor: "New doctor", clinic: "New clinic", fromTime: "2027-01-01T11:10:00+02:00", toTime: "2027-01-01T11:30:00+02:00" } };
  const calendar = { prompt: "Update the existing calendar event to the new visit." };
  const replacement: AppointmentView = { ...first, proposalId: "replacement", approvalToken: "replacement-token", calendar,
    review: { ...first.review, oldDoctor: "Original doctor", oldClinic: "Original clinic", currentTime: "2027-01-18T10:00:00+02:00" } };
  const confirm = vi.fn()
    .mockResolvedValueOnce({ state: "existing_appointment", replacementCard: replacement })
    .mockResolvedValueOnce({ state: "rescheduled" });
  const sendMessage = vi.fn(async () => {});
  let saved: ReturnType<ReturnType<ConnectAppointmentCard>["savedState"]>;
  const adapter: ConnectAppointmentCard = ({ render }) => ({
    async start(_element, ready) { ready(false); render(first); },
    confirm, savedState: () => saved, saveState(state) { saved = state; }, async reportOutcome() {}, sendMessage, async downloadCalendar() {},
  });
  const markup = renderAppointmentCard("appointment", "const connectAppointmentCard = adapter;");
  const view = mount(markup, adapter);
  await view.perform("confirm:click");
  expect(view.element("title").textContent).toBe("Replace this appointment?");
  expect(view.element("current-provider").textContent).toContain("Original doctor");
  expect(view.element("target-provider").textContent).toContain("New doctor");
  expect(view.element("confirm").textContent).toBe("Confirm replacement");
  expect(view.element("calendar").hidden).toBe(true);
  await view.perform("calendar-chat:click");
  expect(sendMessage).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledOnce();
  const reopened = mount(markup, adapter);
  expect(reopened.element("title").textContent).toBe("Replace this appointment?");
  expect(reopened.element("confirm").disabled).toBe(false);
  await reopened.perform("confirm:click");
  expect(confirm).toHaveBeenLastCalledWith({ proposalId: "replacement", approvalToken: "replacement-token" });
  expect(reopened.element("status").textContent).toContain("replacement is confirmed");
  expect(saved?.replacement?.view.approvalToken).toBeUndefined();
  const afterSuccess = mount(markup, adapter);
  expect(afterSuccess.element("confirm")).toMatchObject({ hidden: true, disabled: true });
  expect(afterSuccess.element("status").textContent).toContain("replacement is confirmed");
  expect(afterSuccess.element("calendar").hidden).toBe(false);
  expect(afterSuccess.element("calendar-chat").textContent).toBe("Update my calendar");
  expect(afterSuccess.element("calendar-file").hidden).toBe(true);
  expect(sendMessage).not.toHaveBeenCalled();
  await afterSuccess.perform("calendar-chat:click");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(calendar.prompt);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("completes the SMS view using only its sign-in adapter", async () => {
  const act = vi.fn(async () => ({ state: "complete" as const }));
  const resume = vi.fn(async () => {});
  const adapter: ConnectSignInCard = render => ({
    async start() { render({ state: "otp", flowId: "example" }); }, act, resume,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  expect(view.element("title").textContent).toBe("Check your phone");
  expect(view.element("resume").hidden).toBe(true);
  await view.perform("resume:click");
  expect(resume).not.toHaveBeenCalled();
  expect(act).not.toHaveBeenCalled();
  await view.perform("form:submit");
  expect(act).toHaveBeenCalledExactlyOnceWith({ flowId: "example", action: "otp", code: "123456" });
  expect(view.element("title").textContent).toBe("Your account is connected");
  expect(view.element("resume").hidden).toBe(false);
  await view.perform("resume:click");
  await view.perform("resume:click");
  expect(resume).toHaveBeenCalledTimes(1);
});

it("shows the keyboard hint in Russian and keeps the language after submitting the SMS code", async () => {
  const adapter: ConnectSignInCard = render => ({
    async start() { render({ state: "otp", flowId: "example", language: "ru" }); },
    async act() { return { state: "complete" }; },
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  expect(view.element("intro").textContent).toContain("над клавиатурой");
  expect(view.element("sign-in")).toMatchObject({ lang: "ru", dir: "ltr" });
  await view.perform("form:submit");
  expect(view.element("title").textContent).toBe("Аккаунт подключён");
});

it.each(["credentials", "saved"] as const)("continues after verified SMS when sign-in starts with %s", async action => {
  const act = vi.fn(async (input: { action: string }) => ({
    state: input.action === "otp" ? "complete" as const : "otp" as const,
  }));
  const resume = vi.fn(async () => {});
  const finish = vi.fn(() => expect(resume).toHaveBeenCalledTimes(1));
  const adapter: ConnectSignInCard = render => ({
    async start() {
      render({ state: "credentials", flowId: "example", viewId: "sms-view", hasSavedDetails: action === "saved", resumeRequest: true });
    },
    act,
    resume, finish,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  await view.perform("form:submit");
  expect(act.mock.calls[0]?.[0].action).toBe(action);
  expect(resume).not.toHaveBeenCalled();
  expect(view.element("submit").textContent).toBe("Connect and continue");
  await view.perform("form:submit");
  expect(act.mock.calls[1]?.[0].action).toBe("otp");
  expect(resume).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledExactlyOnceWith("sms-view");
  expect(view.element("form").hidden).toBe(true);
  expect(view.element("resume").hidden).toBe(true);
  await view.perform("resume:click");
  expect(resume).toHaveBeenCalledTimes(1);
});

it("offers a retry if the chat declines to continue after successful sign-in", async () => {
  const resume = vi.fn(async () => {}).mockRejectedValueOnce(new Error("unavailable"));
  const finish = vi.fn();
  const adapter: ConnectSignInCard = render => ({
    async start() { render({ state: "otp", flowId: "example", resumeRequest: true }); },
    async act() { return { state: "complete" }; },
    resume, finish,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  await view.perform("form:submit");
  expect(view.element("resume")).toMatchObject({ hidden: false, disabled: false });
  expect(finish).not.toHaveBeenCalled();
  await view.perform("resume:click");
  expect(resume).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledOnce();
});

it("discards the old patient's continuation when the same widget opens another login", async () => {
  const resume = vi.fn(async () => {});
  let deliver: Parameters<ConnectSignInCard>[0];
  const adapter: ConnectSignInCard = render => ({
    async start() {
      deliver = render;
      render({ state: "otp", flowId: "first", requireResumeIntent: true, resumeRequest: true,
        resumeIntent: { tool: "meuhedet_future_appointments", args: { profileRef: "first-patient" } },
      });
    },
    async act() { return { state: "complete" }; },
    resume,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  deliver!({ state: "otp", flowId: "second", requireResumeIntent: true, resumeRequest: false });
  await view.perform("form:submit");
  expect(view.element("resume").hidden).toBe(true);
  await view.perform("resume:click");
  expect(resume).not.toHaveBeenCalled();
});
