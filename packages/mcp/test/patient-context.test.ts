import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CookieJar } from "tough-cookie";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MeuhedetAppointmentClient, MeuhedetClient, type FetchFunction, type MeuhedetSession } from "@meuhedet/core";
import { expect, it, vi } from "vitest";
import { createMeuhedetHttpMcp } from "../src/http";
import { createPatientContext } from "../src/patient-context";

const owner = { Id: "owner", IdType: 1, FullName: "Example owner", Guid: "" };
const dependent = { Id: "dependent", IdType: 1, FullName: "Example dependent", Guid: "server-issued-selector" };
const stamp = "2026-12-07T00:00:00Z";
const slot = { providerId: "2_demo", date: "2027-06-21", fromTime: "2027-06-21T10:10:00+03:00", toTime: "2027-06-21T10:20:00+03:00" };

async function fixture(existingAppointments = false, importedSelection = false) {
  const cookies = new CookieJar();
  if (importedSelection) await cookies.setCookie("meuhedet.current.member2=" + dependent.Guid + "; Path=/; Secure", "https://online.meuhedet.co.il");
  const session: MeuhedetSession = { provider: "meuhedet", version: 1, authenticatedAt: stamp, cookies: await cookies.serialize() };
  let saved: MeuhedetSession | null = session;
  let revoked = false;
  let expiredAtPortal = false;
  let chat = "chat-a";
  let created = 0;
  let booked = false;
  const calendarPatients: string[] = [];
  const codePatients: string[] = [];
  const labPatients: string[] = [];
  const changes: { action: string; patient: string }[] = [];
  const newTime = "2027-06-21T11:10:00+03:00";
  const appointments = new Map([owner, dependent].map(patient => [patient.Id, existingAppointments ? slot.fromTime : undefined]));
  const visit = (time: string) => ({
    ProviderName: "Demo doctor", ServiceId: "demo", ServiceType: 2, AppointmentType: 0,
    AppointmentDateAndTime: time, AppointmentDate: "2027-06-21T00:00:00",
    FromTime: "0001-01-01" + time.slice(10, 19), ToTime: "0001-01-01" + time.slice(10, 14) + "20:00",
    AvailableActions: [2, 3], IsExternalAppointment: false, AppointmentTimePassed: false,
    DoctorOrganizationCode: 0, ExternalAppointmentId: "mock-appointment",
  });
  const storedContext = new Map<string, { patientRef: string; revision: string }>();
  const store = { load: async () => saved, save: async (value: MeuhedetSession) => { saved = value; }, delete: async () => { saved = null; } };
  const fetch: FetchFunction = async (url, init) => {
    if (expiredAtPortal) return new Response(null, { status: 401 });
    const selected = new Headers(init?.headers).get("cookie")?.includes(dependent.Guid) ? dependent : owner;
    const path = new URL(url.toString()).pathname;
    switch (path) {
      case "/api/Personal/User": return Response.json({ LoginUser: owner, CurrentUser: selected, FamilyMembers: revoked ? [owner] : [owner, dependent] });
      case "/umbraco/api/PersonalDashboardApi/LabStickers":
        return Response.json({ Stickers: [{ TestDate: "2027-06-21", LabCode: "1", StickerId: "2" }] });
      case "/api/labs/1/stickers/2":
        labPatients.push(selected.Id);
        return Response.json({ testSections: [], detailsSection: {} });
      case "/umbraco/api/AppointmentApi/TemporaryVisitApprovalCode":
        codePatients.push(selected.Id);
        return Response.json({ ConfirmationNumber: "1234" });
      case "/umbraco/api/AppointmentApi/FutureAppointmentsOnly":
        calendarPatients.push(selected.Id);
        return Response.json({ FutureAppointments: [{ AppointmentDateAndTime: slot.fromTime, ProviderName: selected.FullName, ServiceId: "demo", ServiceType: 2 }] });
      case "/umbraco/api/AppointmentApi/VisitsAndAppointments": {
        const current = appointments.get(selected.Id);
        return Response.json({ FutureAppointments: current ? [visit(current)] : booked ? [visit(slot.fromTime)] : [] });
      }
      case "/umbraco/api/IndexSearchApi/RecordIndexSearch":
        return Response.json({ Id: "2_demo", Type: 2, Name: "Demo doctor", City: "Example city", DoctorOrganizationCode: 0, AvailabileForOnLine: true });
      case "/api/appointment/start/2/demo/0/create":
      case "/api/appointment/start/2/demo/0/delete":
        return Response.json({
          session: { id: "demo", type: 2, appointmentType: 0, allowedTypes: [0], prevalidation: null },
          details: { organizationCode: 0 }, markers: { restricted: false },
          meta: { billing: null, disclaimer: null, messages: { group: null, aptType: "" } },
          steps: path.endsWith("/delete") ? [{ blocks: ["cancel.block"] }]
            : [{ blocks: ["details.block"] }, { blocks: ["datepicker.block"] }, { blocks: ["summary.block"] }],
        });
      case "/api/appointment/daily/2/demo/0":
        return Response.json([{ fromTime: slot.fromTime, toTime: slot.toTime }, { fromTime: newTime, toTime: "2027-06-21T11:20:00+03:00" }]);
      case "/api/appointment/update":
        changes.push({ action: "update", patient: selected.Id });
        appointments.set(selected.Id, newTime);
        return Response.json({});
      case "/api/appointment/delete":
        changes.push({ action: "delete", patient: selected.Id });
        appointments.set(selected.Id, undefined);
        return Response.json({});
      case "/api/appointment/create":
        if (selected !== dependent) throw new Error("The booking must reach the confirmed patient.");
        created++;
        booked = true;
        return Response.json({});
      default: throw new Error("Unexpected mocked request");
    }
  };
  const server = createMeuhedetHttpMcp({
    profileStore: { load: async () => ({ username: "123456789", mobilePhoneNumber: "0500000000" }), save: async () => {}, delete: async () => {} },
    createAuth: () => ({
      beginLogin: async () => ({ id: "mock-challenge" }),
      completeLogin: async () => {
        expiredAtPortal = false;
        return { ...session, authenticatedAt: "2026-12-07T00:01:00Z" };
      },
      cancelLogin: async () => {},
    }),
    patientContextStore: { load: async key => storedContext.get(key), save: async (key, value) => { storedContext.set(key, value); } },
    patientConnection: session => new MeuhedetClient({ session, fetch }),
    allowNewAppointments: true, allowCancellation: true, allowReschedule: true, appointmentCards: true, inChatSignIn: true, store, now: () => Date.parse(stamp),
    connect: (session, patient) => new MeuhedetClient({ session, patient, fetch }),
    bookings: (session, patient) => new MeuhedetAppointmentClient({ session, patient, fetch, allowBooking: true, now: () => Date.parse(stamp) }),
    rescheduling: (session, patient) => new MeuhedetAppointmentClient({ session, patient, fetch, allowReschedule: true, now: () => Date.parse(stamp) }),
    cancellations: (session, patient) => new MeuhedetAppointmentClient({ session, patient, fetch, allowCancellation: true, now: () => Date.parse(stamp) }),
    bookingJournal: { status: async () => null, claim: async () => true, settle: async () => {} },
  });
  const client = new Client({ name: "patient-context-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), { fetch: async (input, init) =>
    server.handler.fetch(new Request(input, init)),
  }));
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args,
    _meta: { "openai/organization": "org", "openai/subject": "subject", "openai/session": chat } });
  const profiles = async () => (await call("meuhedet_list_profiles")).structuredContent as {
    active: { profileRef: string }; profiles: { profileRef: string; name: string }[];
  };
  return { call, profiles, calendarPatients, codePatients, labPatients, changes, appointments, newTime, expire: () => { saved = null; }, setChat: (id: string) => { chat = id; }, revoke: () => { revoked = true; },
    expireAtPortal: () => { expiredAtPortal = true; }, wasCreated: () => created,
    storedCookies: () => saved?.cookies.cookies, close: async () => { await client.close(); server.close(); } };
}

it("keeps one-off selection separate from the saved profile for each conversation", async () => {
  const f = await fixture();
  try {
    const listing = await f.profiles();
    const member = listing?.profiles.find(row => row.name === dependent.FullName);
    expect(member).toBeDefined();
    expect(JSON.stringify(listing)).not.toContain(dependent.Guid);
    const explicit = await f.call("meuhedet_future_appointments", { profileRef: member!.profileRef });
    expect(explicit.structuredContent).toMatchObject({ patient: { name: dependent.FullName } });
    expect((await f.call("meuhedet_future_appointments")).structuredContent).toMatchObject({ patient: { name: owner.FullName } });
    await f.call("meuhedet_select_profile", { profileRef: member!.profileRef });
    f.setChat("chat-b");
    expect((await f.call("meuhedet_future_appointments")).structuredContent).toMatchObject({ patient: { name: owner.FullName } });
    const wrongChat = await f.call("meuhedet_future_appointments", { profileRef: member!.profileRef });
    expect(wrongChat.structuredContent).toMatchObject({ error: { code: "PATIENT_PROFILE_UNAVAILABLE" } });
    f.setChat("chat-a");
    expect((await f.call("meuhedet_future_appointments")).structuredContent).toMatchObject({ patient: { name: dependent.FullName } });
    expect(f.calendarPatients).toEqual(["dependent", "owner", "owner", "dependent"]);
    expect(f.storedCookies()).toEqual([]);
    f.revoke();
    const unavailable = await f.call("meuhedet_future_appointments");
    expect(unavailable.structuredContent).toMatchObject({ error: { code: "PATIENT_PROFILE_UNAVAILABLE" } });
    expect(f.calendarPatients).toHaveLength(4);
  } finally { await f.close(); }
});

it("invalidates a stale confirmation when the chat selection changes and books only for the reviewed patient", async () => {
  const f = await fixture();
  try {
    const { profiles } = await f.profiles();
    const profileRef = profiles.find(row => row.name === dependent.FullName)!.profileRef;
    const ownerRef = profiles.find(row => row.name === owner.FullName)!.profileRef;
    const prepare = () => f.call("meuhedet_prepare_appointment", { ...slot, profileRef });
    const confirm = async (card: Awaited<ReturnType<typeof prepare>>) => f.call("meuhedet_confirm_appointment_card", {
      proposalId: (card._meta?.appointmentCard as { proposalId: string }).proposalId,
      approvalToken: card._meta?.bookingCardToken,
    });
    const first = await prepare();
    expect(first._meta?.appointmentCard).toMatchObject({ patientName: dependent.FullName });
    await f.call("meuhedet_select_profile", { profileRef: ownerRef });
    const stale = await confirm(first);
    expect(stale.structuredContent).toMatchObject({ error: { code: "PATIENT_CONTEXT_CHANGED" } });
    expect(f.wasCreated()).toBe(0);
    const fresh = await prepare();
    expect((await confirm(fresh)).structuredContent).toMatchObject({ state: "booked", patient: { name: dependent.FullName } });
    expect(f.wasCreated()).toBe(1);
    expect(f.storedCookies()).toEqual([]);
  } finally { await f.close(); }
});

it("keeps cardless requests independent across chats and never returns a code for an outdated patient selection", async () => {
  const f = await fixture();
  try {
    const a = await f.profiles();
    const tokenA = (await f.call("meuhedet_cardless_visit", { profileRef: a.profiles[1].profileRef }))._meta?.token;
    f.setChat("chat-b");
    const b = await f.profiles();
    const tokenB = (await f.call("meuhedet_cardless_visit", { profileRef: b.profiles[0].profileRef }))._meta?.token;
    expect((await f.call("meuhedet_cardless_visit_action", { token: tokenA })).isError).toBe(true);
    f.setChat("chat-a");
    const resultA = await f.call("meuhedet_cardless_visit_action", { token: tokenA });
    expect(resultA.structuredContent).toMatchObject({ state: "issued", patient: { name: dependent.FullName } });
    expect(JSON.stringify(resultA.structuredContent)).not.toContain("1234");
    f.setChat("chat-b");
    expect((await f.call("meuhedet_cardless_visit_action", { token: tokenB })).structuredContent).toMatchObject({ state: "issued" });
    expect(f.codePatients).toEqual(["dependent", "owner"]);
    const stale = (await f.call("meuhedet_cardless_visit", { profileRef: b.profiles[0].profileRef }))._meta?.token;
    await f.call("meuhedet_select_profile", { profileRef: b.profiles[1].profileRef });
    expect((await f.call("meuhedet_cardless_visit_action", { token: stale })).structuredContent)
      .toMatchObject({ error: { code: "PATIENT_CONTEXT_CHANGED" } });
    expect(f.codePatients).toEqual(["dependent", "owner"]);
  } finally { await f.close(); }
});

it("only accepts an appointment or lab reference from the patient's own results", async () => {
  const f = await fixture();
  try {
    const [self, child] = (await f.profiles()).profiles;
    const visit = await f.call("meuhedet_future_appointments", { profileRef: child.profileRef });
    const { appointmentRef } = (visit.structuredContent as { Items: { appointmentRef: string }[] }).Items[0];
    expect(appointmentRef).toMatch(/^[a-f0-9]{64}$/);
    const mismatch = await f.call("meuhedet_prepare_cancellation", {
      profileRef: self.profileRef, appointmentRef, providerId: slot.providerId, currentTime: slot.fromTime,
    });
    expect(mismatch.structuredContent).toMatchObject({ error: { code: "PATIENT_APPOINTMENT_REFERENCE_REQUIRED" } });
    const labs = await f.call("meuhedet_lab_stickers", { profileRef: child.profileRef });
    const { labRef } = (labs.structuredContent as { Stickers: { labRef: string }[] }).Stickers[0];
    const detail = { labRef, labCode: "1", stickerId: "2", date: "20270621" };
    const other = await f.call("meuhedet_lab_result", { ...detail, profileRef: self.profileRef });
    expect(other.structuredContent).toMatchObject({ error: { code: "PATIENT_LAB_REFERENCE_REQUIRED" } });
    const same = await f.call("meuhedet_lab_result", { ...detail, profileRef: child.profileRef });
    expect(same.structuredContent).toMatchObject({ patient: { name: dependent.FullName }, testSections: [] });
    expect(f.labPatients).toEqual(["dependent"]);
  } finally { await f.close(); }
});

it("resumes only the exact interrupted read and preserves the saved patient after SMS sign-in", async () => {
  const f = await fixture();
  try {
    const child = (await f.profiles()).profiles[1];
    await f.call("meuhedet_select_profile", { profileRef: child.profileRef });
    f.expire();
    const interrupted = await f.call("meuhedet_future_appointments", { profileRef: child.profileRef });
    const { resumeId } = interrupted.structuredContent as { resumeId: string };
    expect(resumeId).toBeDefined();
    f.setChat("chat-b");
    const other = await f.call("meuhedet_sign_in", { resumeId, resumeRequest: true });
    expect(other._meta).toMatchObject({ resumeRequest: false, requireResumeIntent: true });
    await f.call("meuhedet_sign_in_action", { flowId: other._meta?.flowId, action: "cancel" });
    f.setChat("chat-a");
    const login = await f.call("meuhedet_sign_in", { resumeId, resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: true,
      resumeIntent: { tool: "meuhedet_future_appointments", args: { profileRef: child.profileRef } },
    });
    const flowId = login._meta?.flowId;
    expect((await f.call("meuhedet_sign_in_action", { flowId, action: "saved" })).structuredContent).toMatchObject({ state: "otp" });
    expect((await f.call("meuhedet_sign_in_action", { flowId, action: "otp", code: "123456" })).structuredContent).toMatchObject({ state: "complete" });
    expect((await f.call("meuhedet_future_appointments")).structuredContent).toMatchObject({ patient: { name: dependent.FullName } });
    expect(f.calendarPatients).toEqual(["dependent"]);
  } finally { await f.close(); }
});

it("resumes profile lookup after the portal expires a saved session", async () => {
  const f = await fixture();
  try {
    f.expireAtPortal();
    const interrupted = await f.call("meuhedet_list_profiles");
    const result = interrupted.structuredContent as { resumeId?: string };
    expect(result).toMatchObject({ error: { code: "REAUTHENTICATION_REQUIRED" }, resumeId: expect.any(String) });
    const login = await f.call("meuhedet_sign_in", { resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: true,
      resumeIntent: { tool: "meuhedet_list_profiles", args: {} },
    });
    const flowId = login._meta?.flowId;
    await f.call("meuhedet_sign_in_action", { flowId, action: "saved" });
    const done = await f.call("meuhedet_sign_in_action", { flowId, action: "otp", code: "123456" });
    expect(done.structuredContent).toMatchObject({ state: "complete" });
    expect(done._meta).toMatchObject({ flowId, resumeRequest: true,
      resumeIntent: { tool: "meuhedet_list_profiles", args: {} },
    });
    expect((await f.profiles()).profiles).toHaveLength(2);
    expect(f.calendarPatients).toEqual([]);
  } finally { await f.close(); }
});

it("resumes availability for the same patient, provider and date after reauthentication", async () => {
  const f = await fixture();
  try {
    const [, child] = (await f.profiles()).profiles;
    const args = { profileRef: child.profileRef, providerId: slot.providerId, date: slot.date, appointmentType: 0, scope: "day" };
    f.expireAtPortal();
    const interrupted = await f.call("meuhedet_appointment_availability", args);
    const result = interrupted.structuredContent as { resumeId: string };
    expect(result.resumeId).toEqual(expect.any(String));
    const login = await f.call("meuhedet_sign_in", { resumeRequest: true, resumeId: result.resumeId });
    expect(login._meta).toMatchObject({ resumeRequest: true,
      resumeIntent: { tool: "meuhedet_appointment_availability", args },
    });
  } finally { await f.close(); }
});

it("resumes booking preparation for the same patient without confirming the booking", async () => {
  const f = await fixture();
  try {
    const [, child] = (await f.profiles()).profiles;
    const args = { ...slot, profileRef: child.profileRef };
    f.expire();
    const interrupted = await f.call("meuhedet_prepare_appointment", args);
    const result = interrupted.structuredContent as { resumeId: string };
    expect(result.resumeId).toEqual(expect.any(String));
    const login = await f.call("meuhedet_sign_in", { resumeId: result.resumeId, resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: true, resumeIntent: { tool: "meuhedet_prepare_appointment", args } });
    const flowId = login._meta?.flowId;
    await f.call("meuhedet_sign_in_action", { flowId, action: "saved" });
    await f.call("meuhedet_sign_in_action", { flowId, action: "otp", code: "123456" });
    const proposed = await f.call("meuhedet_prepare_appointment", args);
    expect(proposed.structuredContent).toMatchObject({ confirmationMode: "card", appointmentChanged: false });
    expect(f.wasCreated()).toBe(0);
  } finally { await f.close(); }
});

it("refreshes the calendar after an interrupted confirmation without replaying it", async () => {
  const f = await fixture();
  try {
    const [, child] = (await f.profiles()).profiles;
    const initial = await f.call("meuhedet_prepare_appointment", { ...slot, profileRef: child.profileRef });
    const confirmation = {
      proposalId: (initial._meta?.appointmentCard as { proposalId: string }).proposalId,
      approvalToken: initial._meta?.bookingCardToken,
    };
    f.expire();
    const failed = await f.call("meuhedet_confirm_appointment_card", confirmation);
    const { resumeId } = failed.structuredContent as { resumeId: string };
    expect(resumeId).toEqual(expect.any(String));
    const login = await f.call("meuhedet_sign_in", { resumeId, resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: true,
      resumeIntent: { tool: "meuhedet_future_appointments", args: { profileRef: child.profileRef } },
    });
    expect(JSON.stringify(login._meta)).not.toContain(confirmation.approvalToken);
    expect(f.wasCreated()).toBe(0);
  } finally { await f.close(); }
});

it("does not choose between two different pending reads when the resume ID is omitted", async () => {
  const f = await fixture();
  try {
    const [self, child] = (await f.profiles()).profiles;
    f.expire();
    for (const { profileRef } of [self, child]) await f.call("meuhedet_future_appointments", { profileRef });
    const login = await f.call("meuhedet_sign_in", { resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: false, requireResumeIntent: true });
    expect(login._meta).not.toHaveProperty("resumeIntent");
  } finally { await f.close(); }
});

it("resolves the patient after sign-in when a read was interrupted before patient verification", async () => {
  const f = await fixture();
  try {
    f.expire();
    const interrupted = await f.call("meuhedet_future_appointments");
    const { resumeId } = interrupted.structuredContent as { resumeId: string };
    expect(resumeId).toEqual(expect.any(String));
    const login = await f.call("meuhedet_sign_in", { resumeId, resumeRequest: true });
    expect(login._meta).toMatchObject({ resumeRequest: true,
      resumeIntent: { tool: "meuhedet_list_profiles", args: {} },
    });
    expect(f.calendarPatients).toEqual([]);
  } finally { await f.close(); }
});

it("restores a selected profile from private storage after restarting the runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "meuhedet-profile-test-"));
  const priorDirectory = process.env.MEUHEDET_CONFIG_DIR;
  vi.stubEnv("MEUHEDET_CONFIG_DIR", directory);
  try {
    const session: MeuhedetSession = { provider: "meuhedet", version: 1, authenticatedAt: stamp, cookies: await new CookieJar().serialize() };
    const connect = (session: MeuhedetSession) => new MeuhedetClient({ session, fetch: async () =>
      Response.json({ LoginUser: owner, CurrentUser: owner, FamilyMembers: [owner, dependent] }),
    });
    const before = createPatientContext(undefined, connect);
    const { value } = await before.list(session, "same-chat");
    await before.select(session, "same-chat", value.profiles[1].profileRef);
    const after = createPatientContext(undefined, connect);
    expect((await after.resolve(session, "same-chat")).target.profile.name).toBe(dependent.FullName);
    expect((await after.resolve(session, "different-chat")).target.profile.name).toBe(owner.FullName);
    const path = join(directory, "patient-context");
    const files = await readdir(path);
    expect(files).toHaveLength(1);
    expect(await readFile(join(path, files[0]), "utf8")).not.toContain(dependent.Guid);
    if (process.platform !== "win32") expect((await stat(join(path, files[0]))).mode & 0o077).toBe(0);
  } finally {
    vi.stubEnv("MEUHEDET_CONFIG_DIR", priorDirectory);
    await rm(directory, { force: true, recursive: true });
  }
});

it.each([["reschedule", "rescheduled", "update"], ["cancellation", "cancelled", "delete"]] as const)(
  "changes only the confirmed patient when two profiles have the same appointment: %s", async (action, outcome, upstreamAction) => {
    const f = await fixture(true);
    try {
      const child = (await f.profiles()).profiles[1];
      const visits = await f.call("meuhedet_future_appointments", { profileRef: child.profileRef });
      const { appointmentRef } = (visits.structuredContent as { Items: { appointmentRef: string }[] }).Items[0];
      const proposal = await f.call("meuhedet_prepare_" + action, {
        profileRef: child.profileRef, appointmentRef, providerId: slot.providerId, currentTime: slot.fromTime,
        ...(action === "reschedule" ? { newTime: f.newTime } : {}),
      });
      expect(proposal._meta?.appointmentCard).toMatchObject({ patientName: dependent.FullName });
      const { proposalId } = proposal._meta?.appointmentCard as { proposalId: string };
      expect(f.changes).toEqual([]);
      const tokenKey = action === "reschedule" ? "rescheduleCardToken" : "cancellationCardToken";
      const result = await f.call("meuhedet_confirm_" + action + "_card", { proposalId, approvalToken: proposal._meta?.[tokenKey] });
      expect(result.structuredContent).toMatchObject({ state: outcome, patient: { name: dependent.FullName } });
      expect(f.changes).toEqual([{ action: upstreamAction, patient: dependent.Id }]);
      expect(f.appointments.get(owner.Id)).toBe(slot.fromTime);
      expect(f.appointments.get(dependent.Id)).toBe(action === "reschedule" ? f.newTime : undefined);
    } finally { await f.close(); }
  },
);

it("starts on the owner profile when a browser session was imported with a family selection", async () => {
  const f = await fixture(false, true);
  try {
    expect((await f.profiles()).active).toMatchObject({ isOwner: true });
    expect((await f.call("meuhedet_future_appointments")).structuredContent).toMatchObject({ patient: { name: owner.FullName } });
    expect(f.calendarPatients).toEqual(["owner"]);
    expect(f.storedCookies()).toEqual([]);
  } finally { await f.close(); }
});

it.each([undefined, false])("advertises the family profile catalog with HTTP configuration %s", async familyProfiles => {
  const server = createMeuhedetHttpMcp({ familyProfiles });
  const client = new Client({ name: "family-catalog-default-test", version: "1" }, {
    versionNegotiation: { mode: { pin: "2026-07-28" } },
  });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), { fetch: async (input, init) =>
      server.handler.fetch(new Request(input, init)),
    }));
    const { tools } = await client.listTools();
    const profiles = tools.filter(tool => ["meuhedet_list_profiles", "meuhedet_select_profile"].includes(tool.name));
    expect(profiles).toHaveLength(familyProfiles === false ? 0 : 2);
  } finally { await client.close(); server.close(); }
});
