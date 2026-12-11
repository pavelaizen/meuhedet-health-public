import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { renderAppointmentCard, renderSignInCard, type ConnectAppointmentCard, type ConnectSignInCard } from "../src/index";

function mount(markup: string, adapter: object) {
  const elements = new Map<string, { hidden: boolean; textContent: string; disabled: boolean }>();
  const handlers = new Map<string, (event: { isTrusted: boolean; preventDefault(): void }) => Promise<void>>();
  function getElementById(id: string) {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, textContent: "", disabled: false,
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

it.each(["credentials", "saved"] as const)("continues after verified SMS when sign-in starts with %s", async action => {
  const act = vi.fn(async (input: { action: string }) => ({
    state: input.action === "otp" ? "complete" as const : "otp" as const,
  }));
  const resume = vi.fn(async () => {});
  const adapter: ConnectSignInCard = render => ({
    async start() {
      render({ state: "credentials", flowId: "example", hasSavedDetails: action === "saved", resumeRequest: true });
    },
    act,
    resume,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  await view.perform("form:submit");
  expect(act.mock.calls[0]?.[0].action).toBe(action);
  expect(resume).not.toHaveBeenCalled();
  expect(view.element("submit").textContent).toBe("Connect and continue");
  await view.perform("form:submit");
  expect(act.mock.calls[1]?.[0].action).toBe("otp");
  expect(resume).toHaveBeenCalledTimes(1);
  await view.perform("resume:click");
  expect(resume).toHaveBeenCalledTimes(1);
});

it("offers a retry if the chat declines to continue after successful sign-in", async () => {
  const resume = vi.fn(async () => {}).mockRejectedValueOnce(new Error("unavailable"));
  const adapter: ConnectSignInCard = render => ({
    async start() { render({ state: "otp", flowId: "example", resumeRequest: true }); },
    async act() { return { state: "complete" }; },
    resume,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  await view.perform("form:submit");
  expect(view.element("resume")).toMatchObject({ hidden: false, disabled: false });
  await view.perform("resume:click");
  expect(resume).toHaveBeenCalledTimes(2);
});
