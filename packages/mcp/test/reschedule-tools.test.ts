import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { createMeuhedetMcpServer } from "../src/tools";
import { createMeuhedetHttpMcp } from "../src/http";
import { calendarOffer } from "../src/appointment-calendar";
import { appointmentCard } from "../src/appointment-card";
import type { BookingJournal, BookingState } from "../src/booking-journal";
import type { MeuhedetSession, PreparedBooking, PreparedCancellation, PreparedReschedule } from "@meuhedet/core";

const choice = { providerId: "2_demo", currentTime: "2027-06-14T11:15:00+03:00", newTime: "2027-03-15T08:45:00+02:00" };
const prepared = {
  choice,
  claimKey: "a".repeat(64),
  review: { ...choice, doctor: "Demo doctor", clinic: "Demo clinic", endTime: "2027-03-15T09:00:00+02:00",
    referralRequiredForFirstVisit: true },
  body: {
    Old: { PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0, Date: "2027-06-14T00:00:00+03:00",
      StartTime: "0001-01-01T11:15:00+02:20", EndTime: "0001-01-01T11:30:00+02:20", ExternalProviderId: "not-for-chat" },
    New: { PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0, Platform: null, Date: "2027-03-15T00:00:00+02:00",
      StartTime: choice.newTime, EndTime: "2027-03-15T09:00:00+02:00", Email: null, Phone: null, PrefId: null },
  },
} satisfies PreparedReschedule;
const cancelChoice = { providerId: choice.providerId, currentTime: choice.currentTime };
const preparedCancellation: PreparedCancellation = {
  choice: cancelChoice, claimKey: prepared.claimKey,
  review: { ...cancelChoice, doctor: prepared.review.doctor, clinic: prepared.review.clinic },
  body: { Deleted: { ...prepared.body.Old, Platform: null, Email: null, Phone: null } },
};
const bookingChoice = { providerId: choice.providerId, date: "2027-03-15", fromTime: choice.newTime, toTime: prepared.review.endTime };
const preparedBooking: PreparedBooking = {
  choice: bookingChoice, claimKey: "b".repeat(64), body: { New: prepared.body.New },
  review: { ...bookingChoice, doctor: prepared.review.doctor, clinic: prepared.review.clinic,
    specialization: "Dermatology", referralRequiredForFirstVisit: false, preferClinicForMoles: true },
};

async function fixture(form: boolean, previewOnly = false, useHttp = false, cancelEnabled = false, bookingEnabled = false, rescheduleCard = false) {
  let time = Date.parse("2026-12-07T00:00:00Z");
  const states = new Map<string, BookingState>();
  const journal: BookingJournal = {
    claim: async key => { if (states.has(key)) return false; states.set(key, "attempting"); return true; },
    settle: async (key, state) => { states.set(key, state); },
    status: async key => states.get(key) ?? null,
  };
  const session = { authenticatedAt: "2026-12-07T00:00:00Z" } as MeuhedetSession;
  const operations = {
    prepareReschedule: vi.fn(async (): Promise<PreparedReschedule> => structuredClone(prepared)),
    submitReschedule: vi.fn(async () => "rescheduled" as const),
    exportSession: async () => session,
  };
  const cancellation = {
    prepareCancellation: vi.fn(async () => structuredClone(preparedCancellation)),
    submitCancellation: vi.fn(async () => "cancelled" as const),
    exportSession: async () => session,
  };
  const booking = {
    prepareBooking: vi.fn(async () => structuredClone(preparedBooking)),
    submitBooking: vi.fn(async () => "booked" as const),
    exportSession: async () => session,
  };
  const options = {
    readOnly: true, allowReschedule: !previewOnly, previewReschedule: previewOnly, appointmentCards: rescheduleCard,
    allowCancellation: cancelEnabled, cancellations: () => cancellation,
    allowNewAppointments: bookingEnabled, bookings: () => booking,
    rescheduling: () => operations, bookingJournal: journal,
    store: { load: async () => session, save: async () => {}, delete: async () => {} },
    now: () => time,
  };
  const client = new Client({ name: "test", version: "1" }, {
    capabilities: form ? { elicitation: { form: {} } } : {},
    versionNegotiation: useHttp ? { mode: { pin: "2026-07-28" } } : undefined,
  });
  const approval = vi.fn(async () => ({ action: "accept" as const, content: { approve: true } }));
  if (form) client.setRequestHandler("elicitation/create", approval);
  let chatSession = "demo-conversation";
  let closeServer: () => Promise<void>;
  if (useHttp) {
    const http = createMeuhedetHttpMcp(options);
    const httpClient = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== "POST") return http.handler.fetch(request);
        const body = await request.json();
        if (body.method === "tools/call") body.params._meta = {
          ...body.params._meta, "openai/subject": "demo-user", "openai/organization": "demo-org", "openai/session": chatSession,
        };
        return http.handler.fetch(new Request(request.url, {
          method: request.method, headers: request.headers, body: JSON.stringify(body),
        }));
      },
    });
    closeServer = async () => { http.close(); };
    await client.connect(httpClient);
  } else {
    const server = createMeuhedetMcpServer(options);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    closeServer = () => server.close();
  }
  const call = (name: string, arguments_: Record<string, unknown>) => client.callTool({ name, arguments: arguments_ });
  const propose = async () => (await call("meuhedet_prepare_reschedule", choice)).structuredContent as Record<string, unknown>;
  const execute = (proposalId: unknown) => call("meuhedet_execute_reschedule", { proposalId });
  return { client, operations, cancellation, booking, approval, propose, execute, call, expire: () => { time += 300_001; },
    setChatSession: (id: string) => { chatSession = id; },
    close: async () => { await client.close(); await closeServer(); } };
}

it("requests a same-chat confirmation before creating a booking and verifies only one submission", async () => {
  const f = await fixture(true, false, true, true, true);
  const book = (proposalId: unknown) => f.call("meuhedet_execute_appointment", { proposalId });
  const prepare = async () => (await f.call("meuhedet_prepare_appointment", bookingChoice)).structuredContent as Record<string, unknown>;
  try {
    const { tools } = await f.client.listTools();
    expect(tools.find(t => t.name === "meuhedet_prepare_appointment")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === "meuhedet_execute_appointment")?.annotations?.readOnlyHint).toBe(false);
    const declined = await prepare();
    expect(declined.review).toMatchObject({ ...bookingChoice, specialization: "Dermatology" });
    f.setChatSession("unrelated-conversation");
    expect((await book(declined.proposalId)).structuredContent).toMatchObject({ error: { code: "BOOKING_APPROVAL_SCOPE_MISMATCH" } });
    f.setChatSession("demo-conversation");
    f.approval.mockImplementationOnce(async () => ({ action: "accept" as const, content: { approve: false } }));
    expect((await book(declined.proposalId)).structuredContent).toMatchObject({ state: "not_approved" });
    expect(f.booking.submitBooking).not.toHaveBeenCalled();
    const approved = await prepare();
    expect((await book(approved.proposalId)).structuredContent).toMatchObject({ state: "booked" });
    await book(approved.proposalId);
    expect(f.booking.submitBooking).toHaveBeenCalledTimes(1);
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    expect(f.cancellation.submitCancellation).not.toHaveBeenCalled();
    expect(JSON.stringify(f.approval.mock.calls)).toContain("Dermatology");
  } finally { await f.close(); }
});

it("requires a separate HTTP approval for cancellation and never uses a transfer proposal to cancel", async () => {
  const f = await fixture(true, false, true, true);
  const cancel = (proposalId: unknown) => f.call("meuhedet_execute_cancellation", { proposalId });
  const prepare = async () => (await f.call("meuhedet_prepare_cancellation", cancelChoice)).structuredContent as Record<string, unknown>;
  try {
    const { tools } = await f.client.listTools();
    expect(tools.find(tool => tool.name === "meuhedet_prepare_cancellation")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(tool => tool.name === "meuhedet_execute_cancellation")?.annotations?.readOnlyHint).toBe(false);
    const transfer = await f.propose();
    expect((await cancel(transfer.proposalId)).isError).toBe(true);
    expect(f.approval).not.toHaveBeenCalled();
    const denied = await prepare();
    expect(denied.review).toMatchObject(cancelChoice);
    expect(JSON.stringify(denied)).not.toContain("not-for-chat");
    f.approval.mockImplementationOnce(async () => ({ action: "accept" as const, content: { approve: false } }));
    expect((await cancel(denied.proposalId)).structuredContent).toMatchObject({ state: "not_approved" });
    expect(f.cancellation.submitCancellation).not.toHaveBeenCalled();
    const accepted = await prepare();
    expect((await cancel(accepted.proposalId)).structuredContent).toMatchObject({ state: "cancelled" });
    await cancel(accepted.proposalId);
    expect(f.cancellation.submitCancellation).toHaveBeenCalledTimes(1);
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    expect(JSON.stringify(f.approval.mock.calls)).toContain("Отменить приём");
  } finally { await f.close(); }
});

it("shares a transfer across modern HTTP rounds and rejects it in a different chat", async () => {
  const f = await fixture(true, false, true);
  try {
    const { tools } = await f.client.listTools();
    expect(tools.some(tool => tool.name.endsWith("_cancellation"))).toBe(false);
    expect(tools.some(tool => tool.name === "meuhedet_execute_appointment")).toBe(false);
    const proposal = await f.propose();
    expect(proposal.review).toMatchObject(choice);
    f.setChatSession("other-conversation");
    expect((await f.execute(proposal.proposalId)).structuredContent).toMatchObject({ error: { code: "RESCHEDULE_APPROVAL_SCOPE_MISMATCH" } });
    expect(f.approval).not.toHaveBeenCalled();
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    f.setChatSession("demo-conversation");
    expect((await f.execute(proposal.proposalId)).structuredContent).toMatchObject({ state: "rescheduled" });
    expect(f.approval).toHaveBeenCalledTimes(1);
    expect(f.operations.submitReschedule).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it("binds a card confirmation to the exact proposal and conversation without exposing its token to the model", async () => {
  const f = await fixture(false, false, true, false, false, true);
  try {
    const { tools } = await f.client.listTools();
    const submit = tools.find(tool => tool.name === "meuhedet_confirm_reschedule_card");
    expect(submit?.annotations?.readOnlyHint).toBe(false);
    expect(submit?._meta?.ui).toEqual({ visibility: ["app"] });
    const prepared = await f.call("meuhedet_prepare_reschedule", choice);
    const proposal = prepared.structuredContent as Record<string, unknown>;
    expect(proposal).toMatchObject({ confirmationMode: "card", appointmentChanged: false });
    expect(proposal.instruction).toMatch(/only.*card/i);
    expect(proposal).not.toHaveProperty("review");
    const card = prepared._meta?.appointmentCard as { proposalId: string; review: object };
    expect(card.review).toMatchObject(choice);
    expect(JSON.stringify([prepared.content, proposal])).not.toContain(card.proposalId);
    expect(JSON.stringify([prepared.content, proposal])).not.toContain(choice.currentTime);
    const token = prepared._meta?.rescheduleCardToken;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify([prepared.content, proposal])).not.toContain(token);
    const confirm = (approvalToken: unknown) => f.call("meuhedet_confirm_reschedule_card", { proposalId: card.proposalId, approvalToken });
    expect((await confirm("a".repeat(43))).structuredContent).toMatchObject({ error: { code: "RESCHEDULE_APPROVAL_INVALID" } });
    f.setChatSession("other-chat");
    expect((await confirm(token)).structuredContent).toMatchObject({ error: { code: "RESCHEDULE_APPROVAL_SCOPE_MISMATCH" } });
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    f.setChatSession("demo-conversation");
    expect((await confirm(token)).structuredContent).toMatchObject({ state: "rescheduled" });
    expect((await confirm(token)).structuredContent).toMatchObject({ error: { code: "RESCHEDULE_PROPOSAL_UNKNOWN" } });
    expect(f.operations.submitReschedule).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it.each([
  ["appointment", preparedBooking.review, "bookingCardToken", "booked", "ChatGPT"],
  ["appointment", preparedBooking.review, "bookingCardToken", "booked", "standard"],
  ["reschedule", prepared.review, "rescheduleCardToken", "rescheduled", "ChatGPT"],
  ["cancellation", preparedCancellation.review, "cancellationCardToken", "cancelled", "ChatGPT"],
  ["appointment", preparedBooking.review, "bookingCardToken", "outcome_uncertain", "ChatGPT"],
] as const)("offers a separate calendar action for %s only after %s is confirmed (%s, %s, %s)", async (action, review, tokenKey, outcome, host) => {
  const origin = host === "ChatGPT" ? "https://chatgpt.com" : "https://host.example";
  const calendar = calendarOffer(review, "demo", Date.now());
  const response = {
    structuredContent: { confirmationMode: "card" },
    _meta: { appointmentCard: { proposalId: "demo", review, calendar, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      [tokenKey]: "test-approval-token" },
  };
  type WidgetState = { privateContent: { proposalId: string; state: string } };
  let widgetState: WidgetState | undefined;
  type Request = { id?: number; method: string; params?: unknown };
  const calls: Request[] = [];
  function open(rejectMessage = false) {
    const elements = new Map<string, { hidden: boolean; disabled: boolean; textContent: string; value: string }>();
    const clicks = new Map<string, (event: { isTrusted: boolean }) => Promise<void>>();
    const getElementById = (id: string) => {
      if (!elements.has(id)) elements.set(id, { hidden: ["calendar", "calendar-file", "calendar-copy"].includes(id),
        disabled: id === "confirm", textContent: "", value: "",
        ...{ addEventListener: (_: string, callback: (event: { isTrusted: boolean }) => Promise<void>) => clicks.set(id, callback) } });
      return elements.get(id)!;
    };
    let receive: (event: object) => void = () => {};
    const parent = { postMessage(message: Request) {
      calls.push(message);
      if (!message.id) return;
      const result = message.method === "ui/initialize" ? { hostCapabilities: { downloadFile: {} } } :
        message.method === "ui/message" ? { isError: rejectMessage } : { structuredContent: { state: outcome } };
      queueMicrotask(() => receive({ source: parent, origin,
        data: { jsonrpc: "2.0", id: message.id, result } }));
    } };
    runInNewContext(appointmentCard(action).markup.match(/<script>([\s\S]*)<\/script>/)![1], {
      window: { parent, ...(host === "ChatGPT" ? { openai: { widgetState, setWidgetState: (state: WidgetState) => { widgetState = state; } } } : {}),
        addEventListener: (_: string, callback: typeof receive) => { receive = callback; } },
      document: { getElementById }, ResizeObserver: class { observe() {} }, setTimeout, clearTimeout,
    });
    receive({ source: parent, origin,
      data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: response } });
    return { get: getElementById, click: (id: string) => clicks.get(id)!({ isTrusted: true }) };
  }
  const card = open();
  expect(card.get("calendar").hidden).toBe(true);
  await card.click("calendar-chat");
  await card.click("confirm");
  if (host === "standard") {
    expect(widgetState).toBeUndefined();
    expect(card.get("confirm")).toMatchObject({ hidden: true, disabled: true });
    expect(card.get("calendar").hidden).toBe(false);
    await card.click("calendar-chat");
    expect(calls.filter(c => c.method === "tools/call")).toHaveLength(1);
    expect(calls.filter(c => c.method === "ui/message")).toHaveLength(1);
    return;
  }
  expect(widgetState).toEqual({ privateContent: { proposalId: "demo", state: outcome } });
  const restored = open(true);
  expect(restored.get("confirm")).toMatchObject({ hidden: true, disabled: true });
  const confirmed = outcome !== "outcome_uncertain";
  expect(restored.get("calendar").hidden).toBe(!confirmed);
  expect(calls.filter(c => c.method === "ui/message" || c.method === "ui/download-file")).toHaveLength(0);
  await restored.click("calendar-chat");
  if (confirmed) {
    expect(restored.get("calendar-copy")).toMatchObject({ hidden: false, value: calendar.prompt });
    await card.click("calendar-chat");
    expect(calls.filter(c => c.method === "ui/message")).toHaveLength(2);
    expect(card.get("calendar-status").textContent).toContain("передан в чат");
    expect(card.get("calendar-file").hidden).toBe(action !== "appointment");
    if (action === "appointment") {
      await card.click("calendar-file");
      expect(calls.find(c => c.method === "ui/download-file")?.params).toMatchObject({
        contents: [{ resource: { mimeType: "text/calendar", text: calendar.file } }],
      });
    }
  } else {
    expect(calls.filter(c => c.method === "ui/message")).toHaveLength(0);
  }
  expect(calls.filter(c => c.method === "tools/call")).toHaveLength(1);
});

it("exports an importable private booking with byte-folded text and offset-aware UTC times", () => {
  const review = { ...preparedBooking.review, clinic: "א".repeat(50) + ";,\\\r\nATTENDEE:test", doctor: "Private doctor" };
  const { file, prompt } = calendarOffer(review, "same-card", 0);
  const lines = file!.trimEnd().split("\r\n");
  expect(lines.every(line => Buffer.byteLength(line) <= 75)).toBe(true);
  expect(lines).toContain("UID:same-card@meuhedet-mcp.invalid");
  expect(lines).toContain("DTSTART:20270315T064500Z");
  expect(lines).toContain("DTEND:20270315T070000Z");
  expect(file!.replace(/\r\n /g, "")).toContain("א".repeat(50) + "\\;\\,\\\\\\nATTENDEE:test");
  expect(lines.some(line => line.startsWith("ATTENDEE:"))).toBe(false);
  expect(file + prompt).not.toMatch(/Private doctor|Dermatology|2_demo/);
});

it.each([
  ["appointment", bookingChoice, "booked"],
  ["cancellation", cancelChoice, "cancelled"],
] as const)("exposes a card for %s with a separate app-only confirmation", async (name, choice, outcome) => {
  const f = await fixture(false, false, true, true, true, true);
  try {
    const { tools } = await f.client.listTools();
    const write = tools.find(tool => tool.name === `meuhedet_confirm_${name}_card`);
    expect(write?.annotations?.readOnlyHint).toBe(false);
    expect(write?._meta?.ui).toEqual({ visibility: ["app"] });
    const proposal = await f.call(`meuhedet_prepare_${name}`, choice);
    expect(proposal.structuredContent).toMatchObject({ confirmationMode: "card", appointmentChanged: false });
    const tokenKey = name === "appointment" ? "bookingCardToken" : "cancellationCardToken";
    const token = proposal._meta?.[tokenKey];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { proposalId } = proposal._meta?.appointmentCard as { proposalId: string };
    const args = { proposalId, approvalToken: token };
    expect((await f.call("meuhedet_confirm_reschedule_card", args)).isError).toBe(true);
    expect((await f.call(`meuhedet_confirm_${name}_card`, args)).structuredContent).toMatchObject({ state: outcome });
    expect((await f.call(`meuhedet_confirm_${name}_card`, args)).isError).toBe(true);
    expect(f.booking.submitBooking).toHaveBeenCalledTimes(name === "appointment" ? 1 : 0);
    expect(f.cancellation.submitCancellation).toHaveBeenCalledTimes(name === "cancellation" ? 1 : 0);
  } finally { await f.close(); }
});

it("shows the lab and exact times in the same-chat approval before submitting a lab transfer", async () => {
  const f = await fixture(true, false, true);
  const labChoice = { ...choice, providerId: "6_000123" };
  f.operations.prepareReschedule.mockResolvedValue({
    ...prepared, choice: labChoice,
    review: { ...prepared.review, ...labChoice, serviceKind: "laboratory", doctor: "Example lab", referralRequiredForFirstVisit: false },
    body: { Old: { ...prepared.body.Old, PoiId: "000123", PoiType: 6 }, New: { ...prepared.body.New, PoiId: "000123", PoiType: 6 } },
  });
  try {
    const propose = async () => (await f.call("meuhedet_prepare_reschedule", labChoice)).structuredContent as Record<string, unknown>;
    const proposal = await propose();
    expect(proposal?.review).toMatchObject({ ...labChoice, serviceKind: "laboratory" });
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    f.approval.mockResolvedValueOnce({ action: "accept", content: { approve: false } });
    expect((await f.execute(proposal?.proposalId)).structuredContent).toMatchObject({ state: "not_approved" });
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    expect((await f.execute((await propose())?.proposalId)).structuredContent).toMatchObject({ state: "rescheduled" });
    const form = JSON.stringify(f.approval.mock.calls);
    for (const value of ["Лаборатория: Example lab", labChoice.currentTime, labChoice.newTime]) expect(form).toContain(value);
    expect(f.operations.submitReschedule).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it("previews an exact transfer without offering a write or issuing an execution proposal", async () => {
  const f = await fixture(false, true);
  try {
    const { tools } = await f.client.listTools();
    expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.some(tool => tool.name === "meuhedet_execute_reschedule")).toBe(false);
    const p = await f.propose();
    expect(p.review).toMatchObject(choice);
    expect(p).toMatchObject({ executionEnabled: false, appointmentChanged: false });
    expect(p).not.toHaveProperty("proposalId");
    expect(JSON.stringify(p)).not.toContain("not-for-chat");
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it("shows the exact transfer and submits once only after host-mediated approval", async () => {
  const f = await fixture(true);
  try {
    const p = await f.propose();
    expect(p.review).toMatchObject(choice);
    expect(JSON.stringify(p)).not.toContain("not-for-chat");
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
    expect((await f.execute(p.proposalId)).structuredContent).toMatchObject({ state: "rescheduled" });
    expect(f.approval).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.approval.mock.calls)).toMatch(/2027-06-14.*2027-03-15/);
    await f.execute(p.proposalId);
    expect(f.operations.submitReschedule).toHaveBeenCalledTimes(1);
    expect((await f.propose()).state).toBe("rescheduled");
  } finally { await f.close(); }
});

it.each(["no form", "declined", "expired", "forged input"] as const)("never sends a write when approval is %s", async reason => {
  const f = await fixture(reason !== "no form");
  try {
    const p = await f.propose();
    if (reason === "declined") f.approval.mockImplementation(async () => ({ action: "accept" as const, content: { approve: false } }));
    if (reason === "expired") f.expire();
    if (reason === "forged input") await f.call("meuhedet_execute_reschedule", { proposalId: p.proposalId, confirmed: true });
    else await f.execute(p.proposalId);
    expect(f.operations.submitReschedule).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
