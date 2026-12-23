import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vitest";
import { ReauthenticationRequired, UpstreamError, type MeuhedetSession } from "@meuhedet/core";
import { createAccountRuntime, createMeuhedetMcpServer } from "../src/tools";
import { startLocalMcp } from "../src/stdio";

it("keeps an opted-in session active through local reads and stops on reauthentication", async () => {
  vi.useFakeTimers();
  const session = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  let saved: MeuhedetSession | null = session;
  const save = vi.fn(async (value: MeuhedetSession) => { saved = value; });
  const remove = vi.fn(async () => { saved = null; });
  const futureAppointments = vi.fn(async () => ({ Items: [] }));
  const empty = async () => ({});
  const [, transport] = InMemoryTransport.createLinkedPair();
  const server = startLocalMcp({
    keepSessionAlive: true, readOnly: true,
    store: { load: async () => saved, save, delete: remove },
    connect: () => ({
      futureAppointments, exportSession: async () => session,
      labStickers: empty, labStickersRange: empty, labSticker: empty, prescriptions: empty,
      activeMedicines: empty, medicineApprovals: empty, purchasedMedicines: empty, prescriptionHistory: empty,
      visitApprovals: empty, visitReferrals: empty,
    }),
  }, transport);
  try {
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(futureAppointments).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(session);
    futureAppointments.mockRejectedValueOnce(new ReauthenticationRequired(401));
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(futureAppointments).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await server.close();
    vi.useRealTimers();
  }
});

it("does not start a queued keepalive after the runtime closes", async () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => null);
  const account = createAccountRuntime({ readOnly: true, keepSessionAlive: true, store: {
    load, save: async () => {}, delete: async () => {},
  } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = account.serialize(() => gate);
  try {
    vi.advanceTimersByTime(4 * 60_000);
    account.close();
    release();
    await pending;
    await account.serialize(async () => {});
    expect(load).not.toHaveBeenCalled();
  } finally {
    release();
    account.close();
    vi.useRealTimers();
  }
});

it("exposes only the bounded read catalog and saves a refreshed session", async () => {
  const saved = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  let writes = 0;
  const server = createMeuhedetMcpServer({
    store: { load: async () => saved, save: async () => { writes++; }, delete: async () => {} },
    connect: () => ({
      exportSession: async () => saved,
      labStickers: async () => ({ data: [] }),
      labStickersRange: async (fromDate, toDate) => ({ Items: [{ date: fromDate, toDate, password: "private" }] }),
      labSticker: async (labCode, stickerId, date) => ({ labCode, stickerId, date, testSections: [{ name: "Hemoglobin", value: "13" }] }),
      prescriptions: async () => ({ data: [{ title: "example", password: "private" }] }),
      activeMedicines: async () => ({ Items: ["active"] }), medicineApprovals: async () => ({}), purchasedMedicines: async () => ({}), prescriptionHistory: async () => ({}),
      futureAppointments: async () => ({ data: [] }),
      visitApprovals: async () => ({ data: [] }),
      visitReferrals: async () => ({ data: [] }),
    }),
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(["meuhedet_prescriptions", "meuhedet_future_appointments", "meuhedet_session_status"]));
    expect(names.every(name => name.startsWith("meuhedet_"))).toBe(true);
    const read = await client.callTool({ name: "meuhedet_prescriptions", arguments: {} });
    expect(JSON.stringify(read)).toContain("example");
    expect(JSON.stringify(read)).not.toContain("private");
    expect(writes).toBe(1);
    const range = await client.callTool({ name: "meuhedet_lab_results", arguments: { fromDate: "2026-02-01", toDate: "2026-02-28" } });
    expect(JSON.stringify(range)).toContain("2026-02-01");
    expect(JSON.stringify(range)).not.toContain("private");
    const detail = await client.callTool({ name: "meuhedet_lab_result", arguments: { labCode: "001", stickerId: "42", date: "20260228" } });
    expect(JSON.stringify(detail)).toContain("Hemoglobin");
    expect(writes).toBe(3);
    const medicine = await client.callTool({ name: "meuhedet_active_medicines", arguments: {} });
    expect(JSON.stringify(medicine)).toContain("active");
    expect(writes).toBe(4);
    const invalid = await client.callTool({ name: "meuhedet_lab_result", arguments: { labCode: "../secret", stickerId: "42", date: "20260228" } });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid)).not.toContain("../secret");
    expect(writes).toBe(4);
  } finally { await client.close(); await server.close(); }
});

it("invalidates an expired session without exposing upstream details", async () => {
  const saved = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  let deleted = false;
  const server = createMeuhedetMcpServer({
    store: { load: async () => deleted ? null : saved, save: async () => {}, delete: async () => { deleted = true; } },
    connect: () => ({
      exportSession: async () => saved,
      labStickers: async () => { throw new ReauthenticationRequired(401); },
      labStickersRange: async () => ({}), labSticker: async () => ({}),
      activeMedicines: async () => ({}), medicineApprovals: async () => ({}), purchasedMedicines: async () => ({}), prescriptionHistory: async () => ({}),
      prescriptions: async () => ({}), futureAppointments: async () => ({}), visitApprovals: async () => ({}), visitReferrals: async () => ({}),
    }),
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const response = await client.callTool({ name: "meuhedet_lab_stickers", arguments: {} });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({ error: { code: "REAUTHENTICATION_REQUIRED" } });
    expect(deleted).toBe(true);
  } finally { await client.close(); await server.close(); }
});

it("returns only selected clinical fields from the read-only catalog", async () => {
  const saved = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  const empty = async () => ({});
  const lab = { LabCode: "001", StickerId: "42", TestDate: "2026-02-28", UnexpectedField: "synthetic private data" };
  let summary: unknown = { Stickers: [lab] };
  const dashboardRow = { AppointmentDate: "2026-02-28", FromTime: "09:30", ProviderName: "Dr. Example", SpecialityName: "Family medicine" };
  const dashboardAppointments = vi.fn(async () => ({ Items: [dashboardRow] }));
  let appointments: unknown = { FutureAppointments: [{ ...dashboardRow, ServiceId: "2_456", ServiceType: 2, ProviderEntry: { Id: "456" } }, {
    AppointmentDateAndTime: "2030-06-17T14:10:00+03:00", ProviderName: "Dr. Specialist", SpecialityName: "Example specialty",
    City: "Example City", AppointmentType: 0, ServiceId: "123", ServiceType: 2,
    ProviderEntry: { Id: "2_123", FirstQueues: { Clinic: { AppointmentDateAndTime: "2030-02-18T13:40:00+02:00" } } },
    AppointmentIdentifier: "synthetic private data",
  }, {
    AppointmentDateAndTime: "2030-06-18T08:15:00+03:00", ProviderName: "Example lab", City: "Example City",
    AppointmentType: 0, ServiceId: "000123", ServiceType: 6, ProviderEntry: { Id: "2_other" },
    ExternalAppointmentId: "synthetic private data",
  }], MemberDetails: { name: "synthetic private data" }, TemporaryApprovalCode: "synthetic private data" };
  const pastRow = { VisitDate: "2026-02-28T00:00:00", VisitTime: "0001-01-01T09:30:00", Visible: true,
    ProviderName: "Dr. Example", SpecialityName: "עיניים", LocationName: "Example Clinic", CustomerId: "synthetic private data" };
  const pastAppointments = vi.fn(async () => [
    { ...pastRow, VisitTime: "0001-01-01T08:30:00" },
    { ...pastRow, VisitTime: "0001-01-01T10:30:00", Visible: false },
    { ...pastRow, VisitDate: "2026-03-01" },
    { ...pastRow, VisitDate: "2026-02-27", VisitTime: null },
    { ...pastRow, ProviderName: "Dr. Other", VisitTime: "11:00" },
    { ...pastRow, SpecialityName: "Family medicine", VisitTime: "12:00" },
    pastRow,
  ]);
  const server = createMeuhedetMcpServer({
    readOnly: true,
    now: () => Date.parse("2026-06-01T12:00:00Z"),
    store: { load: async () => saved, save: async () => {}, delete: async () => {} },
    connect: () => ({
      exportSession: async () => saved,
      labStickers: async () => summary,
      labStickersRange: async () => ({ Items: [lab], HiddenItems: [{ ...lab, StickerId: "123" }] }),
      labSticker: async () => ({ detailsSection: { customer: "synthetic private data" }, testSections: [
        { title: "Blood count", tests: [{ records: [
          { recordType: 2, title: "Hemoglobin", panicLevel: 0, scale: { value: 13, measurementUnit: "g/dL", minRange: 12, maxRange: 16 } },
          { recordType: 3, title: "Qualitative test", single: { value: "negative", remark: "synthetic private data" } },
          { recordType: 1, title: "synthetic private data", single: { value: "synthetic private data" } },
          { recordType: 3, title: "synthetic private data", single: { value: " ", remark: "synthetic private data" } },
        ] }] },
      ] }),
      futureAppointments: async () => appointments, dashboardAppointments, pastAppointments,
      ownMemberId: async () => ({ id: "test-member", idType: 1 }),
      activeMedicines: empty, medicineApprovals: empty, purchasedMedicines: empty, prescriptionHistory: empty,
      prescriptions: empty, visitApprovals: empty, visitReferrals: empty,
    }),
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const list = await client.callTool({ name: "meuhedet_lab_results", arguments: { fromDate: "2026-02-01", toDate: "2026-02-28" } });
    expect(list.structuredContent).toEqual({ Items: [{ LabCode: "001", StickerId: "42", TestDate: "2026-02-28" }] });
    const detail = await client.callTool({ name: "meuhedet_lab_result", arguments: { labCode: "001", stickerId: "42", date: "20260228" } });
    expect(detail.structuredContent).toEqual({ testSections: [{ title: "Blood count", tests: [{ records: [
      { title: "Hemoglobin", panicLevel: 0, scale: { value: 13, measurementUnit: "g/dL", minRange: 12, maxRange: 16 } },
      { title: "Qualitative test", single: { value: "negative" } },
    ] }] }] });
    const future = await client.callTool({ name: "meuhedet_future_appointments", arguments: {} });
    expect(future.structuredContent).toEqual({ Items: [{ ...dashboardRow, providerId: "2_456" }, {
      AppointmentDateAndTime: "2030-06-17T14:10:00+03:00", ProviderName: "Dr. Specialist", SpecialityName: "Example specialty",
      City: "Example City", AppointmentType: 0, providerId: "2_123",
    }, {
      AppointmentDateAndTime: "2030-06-18T08:15:00+03:00", ProviderName: "Example lab", City: "Example City",
      AppointmentType: 0, providerId: "6_000123",
    }] });
    expect(dashboardAppointments).not.toHaveBeenCalled();
    expect(JSON.stringify(future)).not.toContain("2030-02-18");
    for (const response of [list, detail, future]) expect(JSON.stringify(response)).not.toContain("synthetic private data");
    const history = await client.callTool({ name: "meuhedet_past_appointments", arguments: {
      fromDate: "2026-02-27", toDate: "2026-02-28", specialty: "עיניים", doctor: "example", limit: 3,
    } });
    expect(pastAppointments).toHaveBeenCalledWith("2024-06-01");
    const past = { date: "2026-02-28", doctor: "Dr. Example", specialty: "עיניים", clinic: "Example Clinic" };
    expect(history.structuredContent).toEqual({ historyFrom: "2024-06-01", total: 3, appointments: [
      { ...past, time: "09:30" }, { ...past, time: "08:30" }, { ...past, date: "2026-02-27" },
    ] });
    const latest = await client.callTool({ name: "meuhedet_past_appointments", arguments: { toDate: "2026-02-28", specialty: "עיניים", doctor: "example", limit: 1 } });
    expect(latest.structuredContent).toMatchObject({ total: 3, appointments: [{ ...past, time: "09:30" }] });
    summary = { Stickers: [{ TestDate: "2026-02-28" }] };
    const missingReference = await client.callTool({ name: "meuhedet_lab_stickers", arguments: {} });
    expect(missingReference.structuredContent).toMatchObject({ error: { code: "UNEXPECTED_RESPONSE_SHAPE" } });
    appointments = { FutureAppointments: [{ FromTime: "09:30" }] };
    const missingDate = await client.callTool({ name: "meuhedet_future_appointments", arguments: {} });
    expect(missingDate.structuredContent).toMatchObject({ error: { code: "UNEXPECTED_RESPONSE_SHAPE" } });
    appointments = { Unrecognized: [{ name: "synthetic private data" }] };
    const unexpected = await client.callTool({ name: "meuhedet_future_appointments", arguments: {} });
    expect(unexpected.structuredContent).toMatchObject({ error: { code: "UNEXPECTED_RESPONSE_SHAPE" } });
  } finally { await client.close(); await server.close(); }
});

it("exposes only the owner's referral summaries, prescription details and doctor replies", async () => {
  const saved = { provider: "meuhedet", version: 1, authenticatedAt: "2026-01-01", cookies: {} } as unknown as MeuhedetSession;
  const empty = async () => ({});
  const ownCase = { CustomerId: "synthetic-owner", CustomerIdType: 1, LoginCustomerId: "synthetic-owner", LoginCustomerIdType: 1, CustomerPhone: "sensitive-private-field",
    DoctorNameWithDomain: "Dr. Example", DateCreated: "2026-02-28", Status: 2, SecondaryStatus: { Key: 1, Value: "Answered" },
    CustomerReferenceRequest: "Please review the results", DoctorResponse: { DetailedDesc: "Follow up next week", Files: [{ Guid: "sensitive-private-field" }] } };
  let delegated = false;
  const prescriptions = vi.fn(async () => ({ prescriptions: [{ doctorName: "Dr. Example", createdAt: "2026-02-28",
    fileKey: "sensitive-private-field", medicines: [{ description: "Example medicine", catalogNumber: 1, medBookLink: "sensitive-private-field" }] }] }));
  const server = createMeuhedetMcpServer({
    readOnly: true,
    store: { load: async () => saved, save: async () => {}, delete: async () => {} },
    connect: () => ({
      exportSession: async () => saved, labStickers: empty, labStickersRange: empty, labSticker: empty,
      prescriptions: empty, activeMedicines: empty, medicineApprovals: empty, purchasedMedicines: empty,
      futureAppointments: empty, visitApprovals: empty,
      ownMemberId: async () => {
        if (delegated) throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
        return { id: "synthetic-owner", idType: 1 };
      },
      visitReferrals: async () => ({ Items: [{ CustomerId: "synthetic-other", CustomerIdType: 1, DocumentDescription: "sensitive-private-field" },
        { CustomerId: "synthetic-owner", CustomerIdType: 1, FormDate: "2026-02-28", FormDoctorName: "Dr. Example",
        DocumentTypeDesc: "Laboratory referral", DocumentDescription: "Follow-up", DocumentGuid: "sensitive-private-field" }] }),
      prescriptionHistory: prescriptions,
      familyDoctorRequest: async () => ({ doctors: [] }),
      visitSummaries: async ({ fromDate, doctor } = {}) => {
        expect(fromDate).toBe("2026-09-03");
        expect(doctor).toBe("Dr. Test");
        return { total: 1, summaries: [{ date: "2026-09-03", doctor: "Dr. Test", specialty: "Example specialty", documentRef: "a".repeat(64) }] };
      },
      visitSummaryDocument: async reference => {
        expect(reference).toBe("a".repeat(64));
        return { bytes: Buffer.from("synthetic image"), mime: "image/png", name: "Visit summary" };
      },
      instituteResults: async ({ fromDate, toDate, query }) => {
        expect({ fromDate, toDate, query }).toEqual({ fromDate: "2026-01-01", toDate: "2026-12-31", query: "CT" });
        return { fromDate, toDate, total: 1, results: [{ date: "2026-09-03", description: "Demo CT",
          institute: "Example", doctor: "", documentRefs: ["b".repeat(64)] }] };
      },
      instituteReport: async (reference, range) => {
        expect(reference).toBe("b".repeat(64));
        expect(range).toEqual({ fromDate: "2026-01-01", toDate: "2026-12-31" });
        return { bytes: Buffer.from("synthetic image"), mime: "image/png", name: "Institute report" };
      },
      doctorCorrespondence: async () => ({ Items: [
        { ...ownCase, CustomerId: "synthetic-other", LoginCustomerId: "synthetic-other", DoctorResponse: { DetailedDesc: "sensitive-private-field" } }, ownCase,
      ], Pending: [{ ...ownCase, DoctorResponse: null, Status: 1 }], HiddenItems: [{ ...ownCase, CustomerReferenceRequest: "sensitive-private-field" }] }),
    }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const name = "meuhedet_prepare_family_doctor_request";
    const tool = (await client.listTools()).tools.find(tool => tool.name === name);
    const draftSchema = tool?.inputSchema.properties?.draft;
    expect(draftSchema).toMatchObject({ type: "string", maxLength: 200 });
    expect(draftSchema).not.toHaveProperty("pattern");
    const draft = "אבג 1".repeat(40);
    expect((await client.callTool({ name, arguments: { draft } })).structuredContent)
      .toEqual({ doctors: [], draft, sent: false });
    expect((await client.callTool({ name, arguments: {} })).structuredContent)
      .toEqual({ doctors: [], sent: false });
    for (const invalid of [draft + "א", "שלום!", "א\nב", "א📌ב"]) {
      expect((await client.callTool({ name, arguments: { draft: invalid } })).isError).toBe(true);
    }
    const referrals = await client.callTool({ name: "meuhedet_visit_referrals", arguments: {} });
    expect(referrals.structuredContent).toEqual({ Items: [{ FormDate: "2026-02-28", FormDoctorName: "Dr. Example",
      DocumentTypeDesc: "Laboratory referral", DocumentDescription: "Follow-up" }] });
    const history = await client.callTool({ name: "meuhedet_prescription_history", arguments: {} });
    expect(history.structuredContent).toEqual({ prescriptions: [{ doctorName: "Dr. Example", createdAt: "2026-02-28",
      medicines: [{ description: "Example medicine" }] }] });
    const cases = await client.callTool({ name: "meuhedet_doctor_correspondence", arguments: { limit: 1 } });
    expect(cases.structuredContent).toMatchObject({ Items: [{ DoctorNameWithDomain: "Dr. Example", DoctorReply: "Follow up next week" }],
      Pending: [{ Status: 1, Request: "Please review the results" }] });
    for (const result of [referrals, history, cases]) {
      expect(result.isError).toBeFalsy();
      expect(JSON.stringify(result)).not.toMatch(/sensitive-private-field|synthetic-owner|synthetic-other/);
    }
    const visits = await client.callTool({ name: "meuhedet_visit_summaries",
      arguments: { fromDate: "2026-09-03", doctor: "Dr. Test" } });
    expect(visits.structuredContent).toMatchObject({ total: 1, summaries: [{ documentRef: "a".repeat(64) }] });
    const range = { fromDate: "2026-01-01", toDate: "2026-12-31" };
    const exams = await client.callTool({ name: "meuhedet_institute_results", arguments: { ...range, query: "CT" } });
    expect(exams.structuredContent).toMatchObject({ total: 1, results: [{ documentRefs: ["b".repeat(64)] }] });
    const report = await client.callTool({ name: "meuhedet_read_institute_report",
      arguments: { ...range, documentRef: "b".repeat(64) } });
    expect(report.structuredContent).toEqual({ name: "Institute report", page: 1, pages: 1 });
    expect(report.content).toContainEqual(expect.objectContaining({ type: "image", mimeType: "image/png" }));
    const invalidVisit = await client.callTool({ name: "meuhedet_visit_summaries",
      arguments: { fromDate: "2026-09-04", toDate: "2026-09-03" } });
    expect(invalidVisit.isError).toBe(true);
    const visitDoc = await client.callTool({ name: "meuhedet_read_visit_summary", arguments: { documentRef: "a".repeat(64) } });
    expect(visitDoc.structuredContent).toEqual({ name: "Visit summary", page: 1, pages: 1 });
    expect(visitDoc.content).toContainEqual({ type: "image", mimeType: "image/png", data: Buffer.from("synthetic image").toString("base64") });
    delegated = true;
    const denied = await client.callTool({ name: "meuhedet_prescription_history", arguments: {} });
    expect(denied.structuredContent).toMatchObject({ error: { code: "ACCOUNT_CONTEXT_MISMATCH" } });
    expect(prescriptions).toHaveBeenCalledOnce();
  } finally { await client.close(); await server.close(); }
});
