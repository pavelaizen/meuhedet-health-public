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
  const adapter: ConnectSignInCard = render => ({
    async start() { render({ state: "otp", flowId: "example" }); }, act,
  });
  const view = mount(renderSignInCard("const connectSignInCard = adapter;"), adapter);
  expect(view.element("title").textContent).toBe("Check your phone");
  expect(act).not.toHaveBeenCalled();
  await view.perform("form:submit");
  expect(act).toHaveBeenCalledExactlyOnceWith({ flowId: "example", action: "otp", code: "123456" });
  expect(view.element("title").textContent).toBe("Your account is connected");
});
