import { expect, it, vi } from "vitest";
import { CookieJar } from "tough-cookie";
import { MeuhedetClient } from "../src/client";
import { PORTAL_ORIGIN } from "../src/transport";

it("lists both portal result batches and opens only unambiguous reports in the verified account", async () => {
  const owner = { Id: "synthetic-owner", IdType: 1 };
  const child = { Id: "synthetic-child", IdType: 1, FullName: "Example profile", Guid: "child-context" };
  const report = { TestDate: "2026-10-01T10:00:00", TestDateTimeString: "01/10/2026 10:00:00",
    IsInstituteResult: true, FileExist: true, InstituteType: 1, InstitueId: "institute-1",
    Description: "Demo CT", InstituteName: "Example facility", DoctorName: "Example clinician",
    Documents: [21, 35], GuidId: "private-file-guid" };
  const combined = { ...report, TestDateTimeString: "01/10/2026 11:00:00", Description: "Demo echocardiogram", Documents: [] };
  const unavailable = { ...report, Description: "Demo unavailable", FileExist: false };
  const unrelated = { ...report, TestDate: "2026-09-30T10:00:00", Description: "Outside range" };
  let items = [report, unavailable];
  let hiddenItems = [combined, unrelated];
  let current = owner;
  const download = vi.fn<(url: URL) => Response>(() => new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } }));
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input.toString());
    expect(url.origin).toBe(PORTAL_ORIGIN);
    if (url.pathname === "/api/Personal/User")
      return Response.json({ LoginUser: owner, CurrentUser: current, FamilyMembers: [child] });
    if (url.pathname === "/api/ExaminationsApi/Search") {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        FromDate: "2026-10-01T00:00:00.000Z", ToDate: "2026-10-01T23:59:59.999Z",
      });
      return Response.json({ Items: items, HiddenItems: hiddenItems });
    }
    expect(url.pathname).toBe("/umbraco/surface/ExaminationsSurface/GetInstituteFile");
    expect(init?.method).toBe("GET");
    return download(url);
  });
  const session = { provider: "meuhedet" as const, version: 1 as const,
    cookies: await new CookieJar().serialize(), authenticatedAt: "2026-10-01T09:00:00Z" };
  const client = new MeuhedetClient({ session, fetch });
  const range = { fromDate: "2026-10-01", toDate: "2026-10-01" };
  const list = await client.instituteResults(range);
  expect(list.total).toBe(3);
  expect(list.results.map(row => [row.description, row.documentRefs.length])).toEqual([
    ["Demo CT", 2], ["Demo unavailable", 0], ["Demo echocardiogram", 1],
  ]);
  expect(JSON.stringify(list)).not.toMatch(/private-file-guid|institute-1|synthetic-owner|GetInstituteFile/);
  const ct = await client.instituteResults({ ...range, query: "ct" });
  expect(ct.results).toEqual([list.results[0]]);

  const ref = list.results[0].documentRefs[1];
  await expect(client.instituteReport(ref, range)).resolves.toMatchObject({ mime: "application/pdf" });
  expect(Object.fromEntries(download.mock.calls[0][0].searchParams)).toEqual({
    requestType: "1", testDate: report.TestDateTimeString, instId: "institute-1", instType: "1", fileId: "35",
  });
  await client.instituteReport(list.results[2].documentRefs[0], range);
  expect(download.mock.calls[1][0].searchParams.get("requestType")).toBe("3");
  expect(download.mock.calls[1][0].searchParams.get("fileId")).toBe("0");

  hiddenItems = [report];
  expect((await client.instituteResults(range)).results[0].documentRefs).toEqual([]);
  await expect(client.instituteReport(ref, range)).rejects.toMatchObject({ code: "DOCUMENT_NOT_IN_OWN_INSTITUTE_RESULTS" });
  items = [];
  hiddenItems = [];
  await expect(client.instituteReport(ref, range)).rejects.toMatchObject({ code: "DOCUMENT_NOT_IN_OWN_INSTITUTE_RESULTS" });
  current = child;
  await expect(client.instituteReport(ref, range)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_MISMATCH" });
  const delegated = new MeuhedetClient({ session, fetch, patient: {
    owner: { id: owner.Id, idType: 1 }, member: { id: child.Id, idType: 1 }, selector: child.Guid,
  } });
  fetch.mockClear();
  await expect(delegated.instituteResults(range)).rejects.toMatchObject({ code: "INSTITUTE_RESULTS_OWNER_ONLY" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(2);
});
