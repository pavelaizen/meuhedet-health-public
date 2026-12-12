import { describe, expect, it, vi } from "vitest";
import { CookieJar } from "tough-cookie";
import { MeuhedetClient } from "../src/client";
import { PORTAL_ORIGIN } from "../src/transport";
import { replyDocuments } from "../src/doctor-documents";

async function session() {
  const jar = new CookieJar();
  await jar.setCookie("portal=secret; Secure; HttpOnly; Path=/", PORTAL_ORIGIN);
  return { provider: "meuhedet" as const, version: 1 as const, cookies: await jar.serialize(), authenticatedAt: new Date().toISOString() };
}

it("requests a four-digit cardless visit code only for the signed-in member", async () => {
  const login = { Id: "owner", IdType: 1 };
  let selected = { ...login, Id: "other", Guid: "other-context" };
  let confirmation: unknown = " 0123 ";
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input.toString());
    if (url.pathname === "/api/Personal/User") return Response.json({ LoginUser: login, CurrentUser: selected });
    expect(url.pathname).toBe("/umbraco/api/AppointmentApi/TemporaryVisitApprovalCode");
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("x-uid")).toBe(selected.Guid || null);
    return Response.json({ ConfirmationNumber: confirmation, Id: "private" });
  });
  const client = new MeuhedetClient({ session: await session(), fetch });
  await expect(client.issueCardlessVisitCode()).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_MISMATCH" });
  expect(fetch).toHaveBeenCalledTimes(1);
  selected = { ...login, Guid: "" };
  expect(await client.issueCardlessVisitCode()).toBe("0123");
  selected.Guid = "own-context";
  expect(await client.issueCardlessVisitCode()).toBe("0123");
  confirmation = "status changed";
  await expect(client.issueCardlessVisitCode()).rejects.toMatchObject({ code: "CARDLESS_CODE_UNAVAILABLE" });
});

it("reads the portal's past appointment list only in the signed-in member's context", async () => {
  const login = { Id: "owner", IdType: 1 };
  let selected = { ...login, Id: "other" };
  let history: unknown = [{ Visible: true, VisitDate: "2026-05-01T00:00:00" }];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input.toString());
    if (url.pathname === "/api/Personal/User") return Response.json({ LoginUser: login, CurrentUser: selected });
    expect(url.pathname).toBe("/umbraco/api/AppointmentApi/PastAppointmentsOnly");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe('{"FromDate":"2025-06-01T00:00:00.000Z"}');
    return Response.json(history);
  });
  const client = new MeuhedetClient({ session: await session(), fetch });
  await expect(client.pastAppointments("2025-06-01")).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_MISMATCH" });
  expect(fetch).toHaveBeenCalledTimes(1);
  selected = login;
  expect(await client.pastAppointments("2025-06-01")).toEqual(history);
  history = { Items: [] };
  await expect(client.pastAppointments("2025-06-01")).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE_SHAPE" });
});

it("reads only files still attached to the signed-in patient's own visible replies", async () => {
  const member = { id: "owner", idType: 1 };
  const row = { CrmId: 11, CustomerId: member.id, CustomerIdType: 1, LoginCustomerId: member.id, LoginCustomerIdType: 1,
    DoctorResponse: { Files: [
      { Name: "document", Guid: "original", CrmId: 11, SiteId: 1, SourceSystem: 1, FormId: "demo-form", CustomerId: member.id, CustomerIdType: 1 },
      { Name: "other", Guid: "foreign", CustomerId: "other", CustomerIdType: 1 },
    ] } };
  const files = replyDocuments(row, member);
  expect(files).toHaveLength(1);
  expect(files[0].documentRef).toMatch(/^[a-f0-9]{64}$/);
  expect(replyDocuments({ ...row, LoginCustomerId: "other" }, member)).toEqual([]);
  row.DoctorResponse.Files[0].Guid = "file%3D";
  const identity = { Id: member.id, IdType: 1 };
  let visible = true, downloads = 0;
  const client = new MeuhedetClient({ session: await session(), fetch: async (input, init) => {
    expect(init?.method).toBe("GET");
    const url = new URL(input.toString());
    if (url.pathname === "/api/Personal/User") return Response.json({ CurrentUser: identity, LoginUser: identity });
    if (url.pathname.endsWith("/OnlineReferences")) return Response.json({ Items: visible ? [row] : [], Pending: [], HiddenItems: [row] });
    expect(url.pathname).toBe("/umbraco/api/OnlineCommunicationApi/ReferenceFile");
    expect(url.search).toBe("?guid=file%3D");
    downloads++;
    return new Response("%PDF-1.4", { headers: { "content-type": "application/pdf" } });
  } });
  const ref = files[0].documentRef!;
  expect((await client.doctorDocument(ref)).mime).toBe("application/pdf");
  visible = false;
  await expect(client.doctorDocument(ref)).rejects.toMatchObject({ code: "DOCUMENT_NOT_IN_OWN_REPLIES" });
  expect(downloads).toBe(1);
});

it.each([["7", false], ["0", true], [null, false]])("honors the portal recipient status %s", async (key, permitted) => {
  const identity = { Id: "owner", IdType: 1 };
  const client = new MeuhedetClient({ session: await session(), fetch: async (input, init) => {
    expect(init?.method).toBe("GET");
    if (new URL(input.toString()).pathname === "/api/Personal/User") return Response.json({ CurrentUser: identity, LoginUser: identity });
    expect(new URL(input.toString()).pathname).toBe("/umbraco/api/v2/reference/doctors");
    return Response.json({ Groups: [{ Description: "רפואת משפחה", Doctors: [
      { MyDoctor: true, FirstName: "Demo", LastName: "Doctor", AvailablityStatus: { Key: key, Value: "portal status" } },
    ] }] });
  } });
  const draft = await client.familyDoctorRequest();
  expect(draft.doctors).toEqual([{ doctor: "Demo Doctor", available: permitted, reason: "portal status" }]);
  expect(Boolean(draft.portalUrl)).toBe(permitted);
});

describe("first-party lab page contracts (synthetic responses)", () => {
  const member = { Id: "lab-test-owner", IdType: 1 };
  const identity = () => Response.json({ CurrentUser: member, LoginUser: member });
  const isIdentity = (input: string | URL | Request) => new URL(input.toString()).pathname === "/api/Personal/User";

  it("posts the lab page's exact date keys and preserves both visible and hidden items", async () => {
    const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => isIdentity(input) ? identity() : new Response(JSON.stringify({
      Items: [{ LabCode: "12", StickerId: "34", TestDate: "2026-09-02", patientId: "private" }],
      HiddenItems: [{ LabCode: "56", StickerId: "78" }], TotalCount: 2,
    }), { headers: { "content-type": "application/json" } }));
    const client = new MeuhedetClient({ session: await session(), fetch });
    expect(await client.labStickersRange("2026-09-01", "2026-09-29")).toEqual({
      Items: [{ LabCode: "12", StickerId: "34", TestDate: "2026-09-02" }],
      HiddenItems: [{ LabCode: "56", StickerId: "78" }], TotalCount: 2,
    });
    expect(fetch.mock.calls[1][0].toString()).toMatch(/\/umbraco\/api\/LabApi\/Stickers\?uniq_param=\d+$/);
    expect(fetch.mock.calls[1][1]?.method).toBe("POST");
    expect(JSON.parse(fetch.mock.calls[1][1]?.body as string)).toEqual({
      FromDate: "2026-09-01T00:00:00.000Z", ToDate: "2026-09-29T00:00:00.000Z",
    });
  });

  it("gets the detail page endpoint with three validated route arguments", async () => {
    const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => isIdentity(input) ? identity() : new Response(JSON.stringify({
      detailsSection: { files: [] }, testSections: [{ tests: [{ records: [{ value: "positive", panicLevel: 0 }] }] }],
      pregnancySection: null, patientId: "private",
    }), { headers: { "content-type": "application/json" } }));
    const client = new MeuhedetClient({ session: await session(), fetch });
    expect(await client.labSticker("12", "34", "20260902")).toEqual({
      detailsSection: { files: [] }, testSections: [{ tests: [{ records: [{ value: "positive", panicLevel: 0 }] }] }],
      pregnancySection: null,
    });
    expect(fetch.mock.calls[1][0].toString()).toMatch(/^https:\/\/online\.meuhedet\.co\.il\/api\/labs\/12\/stickers\/34\?date=20260902&uniq_param=\d+$/);
  });

  it("rejects invalid dates and route tokens before sending anything", async () => {
    const fetch = vi.fn();
    const client = new MeuhedetClient({ session: await session(), fetch });
    await expect(client.labStickersRange("2026-02-30", "2026-03-01")).rejects.toMatchObject({ code: "INVALID_DATE_RANGE" });
    await expect(client.labSticker("12/other", "34", "20260902")).rejects.toMatchObject({ code: "INVALID_LAB_STICKER_REFERENCE" });
    await expect(client.labSticker("12", "34", "20260230")).rejects.toMatchObject({ code: "INVALID_LAB_STICKER_REFERENCE" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not treat malformed success payloads as empty lab results", async () => {
    const client = new MeuhedetClient({ session: await session(), fetch: async input => isIdentity(input) ? identity() :
      new Response(JSON.stringify({ testSections: [] }), { headers: { "content-type": "application/json" } }) });
    await expect(client.labSticker("12", "34", "20260902")).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE_SHAPE" });
    await expect(client.labStickersRange("2026-09-01", "2026-09-29")).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE_SHAPE" });
  });
  it("reads medication routes and checks their distinct collection shapes", async () => {
    const replies: Record<string, unknown> = {
      "/api/medications/active/all": [{ name: "Example", token: "private" }],
      "/api/medications/meds/approvals": { Approvals: [] },
      "/api/medications/meds/purchased": { Items: [] },
      "/api/medications/prescriptions": { prescriptions: [] },
    };
    const fetch = vi.fn(async (input: string | URL | Request) => new Response(
      JSON.stringify(replies[new URL(input.toString()).pathname]),
      { headers: { "content-type": "application/json" } },
    ));
    const client = new MeuhedetClient({ session: await session(), fetch });
    expect(await client.activeMedicines()).toEqual([{ name: "Example" }]);
    expect(await client.medicineApprovals()).toEqual({ Approvals: [] });
    expect(await client.purchasedMedicines()).toEqual({ Items: [] });
    expect(await client.prescriptionHistory()).toEqual({ prescriptions: [] });
    expect(fetch.mock.calls.map(call => new URL(call[0].toString()).pathname)).toEqual(Object.keys(replies));
  });

  it("reads the dashboard appointment collection using the portal's distinct POST", async () => {
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ Items: [{ AppointmentDate: "2026-02-28", FromTime: "09:30" }] }),
        { headers: { "content-type": "application/json" } }));
    const client = new MeuhedetClient({ session: await session(), fetch });
    const payload = await client.dashboardAppointments();
    expect(payload).toEqual({ Items: [{ AppointmentDate: "2026-02-28", FromTime: "09:30" }] });
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(url.toString()).pathname).toBe("/umbraco/api/PersonalDashboardApi/Apponitments");
    expect(options?.method).toBe("POST");
    expect(options?.body).toBeUndefined();
  });

  it("reads the online doctor inbox through the portal's compatibility header", async () => {
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ Items: [{ DoctorResponse: { DetailedDesc: "Example response" } }], Pending: [] }),
        { headers: { "content-type": "application/json" } }));
    const client = new MeuhedetClient({ session: await session(), fetch });
    expect(await client.doctorCorrespondence()).toEqual({ Items: [{ DoctorResponse: { DetailedDesc: "Example response" } }], Pending: [] });
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(url.toString()).pathname).toBe("/umbraco/api/OnlineCommunicationApi/OnlineReferences");
    expect(options?.method).toBe("GET");
    expect(new Headers(options?.headers).get("x-support-online-references")).toBe("1");
  });

  it("binds the selected member to the login member before reading personal records", async () => {
    const owner = { Id: "example-owner", IdType: 1, Email: "private" };
    let current = owner;
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ LoginUser: owner, CurrentUser: current }), { headers: { "content-type": "application/json" } }));
    const client = new MeuhedetClient({ session: await session(), fetch });
    expect(await client.ownMemberId()).toEqual({ id: "example-owner", idType: 1 });
    const [url] = fetch.mock.calls[0];
    expect(new URL(url.toString()).pathname).toBe("/api/Personal/User");
    expect(new URL(url.toString()).searchParams.get("currentNodeId")).toBe("2327");
    current = { ...owner, IdType: 2 };
    await expect(client.ownMemberId()).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_MISMATCH" });
  });
});

it("filters visit summaries and resolves a fresh download GUID only for the signed-in member", async () => {
  const identity = { Id: "test-member", IdType: 1 };
  const visit = { date: "2026-09-02T22:00:00Z", time: "2026-09-03T18:00:00", doctorName: "Dr. Test",
    doctorSpec: "Example specialty", description: "Example visit", guid: "ephemeral+/=" };
  const priorVisit = { ...visit, date: "2026-08-25", doctorName: "Dr. Other" };
  let rows = [priorVisit, visit];
  let delegated = false;
  let listReads = 0;
  let downloads = 0;
  const client = new MeuhedetClient({ session: await session(), fetch: async (input, init) => {
    const url = new URL(input.toString());
    expect(init?.method).toBe("GET");
    if (url.pathname === "/api/Personal/User")
      return Response.json({ LoginUser: identity, CurrentUser: delegated ? { Id: "another", IdType: 1 } : identity });
    if (url.pathname === "/api/visits/products/summaries") {
      expect(new Headers(init?.headers).get("x-node-id")).toBe("41811");
      listReads++;
      return Response.json({ summaries: rows });
    }
    expect(url.pathname).toBe("/umbraco/api/OnlineCommunicationApi/ReferenceFile");
    expect(url.searchParams.get("guid")).toBe("rotated+/=");
    downloads++;
    return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
  } });
  const list = await client.visitSummaries({ fromDate: "2026-09-03", toDate: "2026-09-03", doctor: "test" });
  const ref = list.summaries[0]?.documentRef ?? "";
  expect(list).toEqual({ total: 1, summaries: [{
    date: "2026-09-03", doctor: "Dr. Test", specialty: "Example specialty", documentRef: expect.stringMatching(/^[0-9a-f]{64}$/),
  }] });
  expect(JSON.stringify(list)).not.toMatch(/ephemeral|test-member/);

  rows = [priorVisit, { ...visit, guid: "rotated+/=" }];
  expect(await client.visitSummaryDocument(ref)).toMatchObject({ mime: "application/pdf", name: "Visit summary" });
  expect(downloads).toBe(1);

  rows = [visit, { ...visit, guid: "duplicate" }];
  expect((await client.visitSummaries()).summaries.every(summary => !summary.documentRef)).toBe(true);
  await expect(client.visitSummaryDocument(ref)).rejects.toMatchObject({ code: "DOCUMENT_NOT_IN_OWN_VISIT_SUMMARIES" });
  rows = [];
  expect(await client.visitSummaries()).toEqual({ total: 0, summaries: [] });
  await expect(client.visitSummaryDocument(ref)).rejects.toMatchObject({ code: "DOCUMENT_NOT_IN_OWN_VISIT_SUMMARIES" });

  delegated = true;
  const readsBeforeMismatch = listReads;
  await expect(client.visitSummaryDocument(ref)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_MISMATCH" });
  expect(listReads).toBe(readsBeforeMismatch);
  expect(downloads).toBe(1);
});
