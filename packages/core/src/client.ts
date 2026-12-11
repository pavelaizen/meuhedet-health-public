import { ReauthenticationRequired, UpstreamError } from "./errors";
import { safeClinical } from "./privacy";
import type { MeuhedetSession } from "./session";
import { MeuhedetTransport, PORTAL_ORIGIN, readCapped, readCappedBytes, type TransportOptions } from "./transport";
import { replyDocuments } from "./doctor-documents";
import { object } from "./directory";
import { visitSummaryRows, type VisitSummaryQuery } from "./visit-summaries";

export interface AccountMemberId { id: string; idType: number; }

/** Account operations observed in Meuhedet's public first-party frontend. */
export class MeuhedetClient {
  readonly transport: MeuhedetTransport;
  constructor(options: TransportOptions = {}) { this.transport = new MeuhedetTransport(options); }
  async exportSession(): Promise<MeuhedetSession> { return this.transport.exportSession(); }
  async logout(): Promise<void> { await this.transport.clearSession(); }

  /** Small dashboard preview. */
  async labStickers(): Promise<unknown> { return readApi(this.transport, "PersonalDashboardApi/LabStickers", false, "Stickers"); }
  /** Lab list for an explicit date window; server boundary semantics are unverified. */
  async labStickersRange(fromDate: string, toDate: string): Promise<unknown> {
    const from = localDay(fromDate);
    const to = localDay(toDate);
    if (from.getTime() > to.getTime()) throw new UpstreamError("INVALID_DATE_RANGE");
    return readClinical(this.transport, new URL("/umbraco/api/LabApi/Stickers", PORTAL_ORIGIN), {
      method: "POST",
      body: JSON.stringify({ FromDate: shiftedIso(from), ToDate: shiftedIso(to) }),
    }, "Items", "HiddenItems");
  }
  /** Detail route used by the lab-sticker page. Date is the yyyyMMdd path date. */
  async labSticker(labCode: string, stickerId: string, date: string): Promise<unknown> {
    if (!/^\d+$/.test(labCode) || !/^\d+$/.test(stickerId) || !/^\d{8}$/.test(date) ||
      !validCompactDay(date))
      throw new UpstreamError("INVALID_LAB_STICKER_REFERENCE");
    const url = new URL(`/api/labs/${labCode}/stickers/${stickerId}`, PORTAL_ORIGIN);
    url.searchParams.set("date", date);
    const value = await readClinical(this.transport, url, { headers: { "x-node-id": "8414" } });
    if (Array.isArray(value) || value === null || typeof value !== "object" ||
      !Array.isArray((value as Record<string, unknown>).testSections) ||
      typeof (value as Record<string, unknown>).detailsSection !== "object" ||
      (value as Record<string, unknown>).detailsSection === null)
      throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    return value;
  }
  /** Active medications endpoint returns a root array. */
  async activeMedicines(): Promise<unknown> {
    const value = await readClinical(this.transport, new URL("/api/medications/active/all", PORTAL_ORIGIN), { headers: { "x-node-id": "41057" } });
    if (!Array.isArray(value)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    return value;
  }
  async medicineApprovals(): Promise<unknown> {
    return readClinical(this.transport, new URL("/api/medications/meds/approvals", PORTAL_ORIGIN), { headers: { "x-node-id": "41057" } }, "Approvals");
  }
  async purchasedMedicines(): Promise<unknown> {
    return readClinical(this.transport, new URL("/api/medications/meds/purchased", PORTAL_ORIGIN), { headers: { "x-node-id": "41057" } }, "Items");
  }
  async prescriptionHistory(): Promise<unknown> {
    return readClinical(this.transport, new URL("/api/medications/prescriptions", PORTAL_ORIGIN), { headers: { "x-node-id": "41057" } }, "prescriptions");
  }
  async prescriptions(): Promise<unknown> { return this.#read("PersonalDashboardApi/Prescriptions", false, "Items"); }
  /** Appointment preview read by the portal dashboard. The spelling is the upstream route. */
  async dashboardAppointments(): Promise<unknown> {
    return readClinical(this.transport, new URL("/umbraco/api/PersonalDashboardApi/Apponitments", PORTAL_ORIGIN), { method: "POST" }, "Items");
  }
  async futureAppointments(): Promise<unknown> { return this.#read("AppointmentApi/FutureAppointmentsOnly", true); }
  async pastAppointments(fromDate: string): Promise<unknown[]> {
    const date = shiftedIso(localDay(fromDate));
    await this.ownMemberId();
    const value = await readClinical(this.transport, new URL("/umbraco/api/AppointmentApi/PastAppointmentsOnly", PORTAL_ORIGIN), {
      method: "POST",
      body: JSON.stringify({ FromDate: date }),
    });
    if (!Array.isArray(value)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    return value;
  }
  async visitApprovals(): Promise<unknown> { return this.#read("OnlineCommunicationApi/GetVisitsApprovals"); }
  async issueCardlessVisitCode(): Promise<string> {
    const { Guid: guid } = await readOwnUser(this.transport);
    if (typeof guid !== "string" || guid.length > 512 || /[^\x20-\x7e]/.test(guid))
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    const value = object(await readClinical(this.transport,
      new URL("/umbraco/api/AppointmentApi/TemporaryVisitApprovalCode", PORTAL_ORIGIN), {
        headers: guid.trim() ? { "x-uid": guid } : {},
        redirect: "manual",
      }));
    const code = typeof value.ConfirmationNumber === "string" ? value.ConfirmationNumber.trim() : "";
    if (!/^\d{4}$/.test(code)) throw new UpstreamError("CARDLESS_CODE_UNAVAILABLE");
    return code;
  }
  async visitReferrals(): Promise<unknown> { return this.#read("OnlineCommunicationApi/GetVisitsRefs"); }
  async ownMemberId(): Promise<AccountMemberId> { return readOwnMember(this.transport); }
  async doctorCorrespondence(): Promise<unknown> {
    const url = new URL("/umbraco/api/OnlineCommunicationApi/OnlineReferences", PORTAL_ORIGIN);
    return readClinical(this.transport, url, { headers: { "x-support-online-references": "1" } }, "Items", "Pending");
  }

  async familyDoctorRequest() {
    await this.ownMemberId();
    const data = object(await readClinical(this.transport, new URL("/umbraco/api/v2/reference/doctors", PORTAL_ORIGIN), {}, "Groups"));
    const family = (data.Groups as unknown[]).map(object).filter(g => g.Description === "רפואת משפחה");
    const doctors = family.flatMap(group => {
      if (!Array.isArray(group.Doctors)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
      return group.Doctors.map(object).filter(d => d.MyDoctor === true).map(d => {
        const status = object(d.AvailablityStatus);
        const available = status.Key === "0" || status.Key === 0;
        return { doctor: [d.FirstName, d.LastName].filter(x => typeof x === "string").join(" "), available,
          reason: typeof status.Value === "string" ? status.Value.slice(0, 300) : "" };
      });
    });
    return { doctors, ...(doctors.some(d => d.available) ? {
      portalUrl: new URL("/פניות-לרופא-שלי/?openCreate=True&setMember=True", PORTAL_ORIGIN).href,
    } : {}) };
  }

  async #ownVisitSummaries() {
    const member = await this.ownMemberId();
    const url = new URL("/api/visits/products/summaries", PORTAL_ORIGIN);
    const response = await readClinical(this.transport, url, { headers: { "x-node-id": "41811" } }, "summaries") as {
      summaries: unknown[];
    };
    return visitSummaryRows(response.summaries, member);
  }

  async visitSummaries({ fromDate, toDate, doctor, limit = 20 }: VisitSummaryQuery = {}) {
    if (fromDate) localDay(fromDate);
    if (toDate) localDay(toDate);
    if (fromDate && toDate && fromDate > toDate) throw new UpstreamError("INVALID_DATE_RANGE");
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new UpstreamError("INVALID_VISIT_SUMMARY_LIMIT");
    const rows = await this.#ownVisitSummaries();
    const references = new Map<string, number>();
    for (const { documentRef } of rows) references.set(documentRef, (references.get(documentRef) ?? 0) + 1);
    const name = doctor?.trim().toLowerCase();
    const matches = rows.filter(row => (!fromDate || row.date >= fromDate) && (!toDate || row.date <= toDate) &&
      (!name || row.doctor.toLowerCase().includes(name)));
    return {
      total: matches.length,
      summaries: matches.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit)
        .map(({ date, doctor, specialty, guid, documentRef }) => ({
          date, doctor, specialty, ...(guid && references.get(documentRef) === 1 ? { documentRef } : {}),
        })),
    };
  }

  async visitSummaryDocument(documentRef: string) {
    const rows = await this.#ownVisitSummaries();
    const matches = rows.filter(row => row.documentRef === documentRef);
    const guid = matches[0]?.guid;
    if (matches.length !== 1 || !guid) throw new UpstreamError("DOCUMENT_NOT_IN_OWN_VISIT_SUMMARIES");
    const url = new URL("/umbraco/api/OnlineCommunicationApi/ReferenceFile", PORTAL_ORIGIN);
    url.searchParams.set("guid", guid);
    return this.#downloadClinicalDocument(url, "Visit summary");
  }

  async doctorDocument(documentRef: string) {
    const member = await this.ownMemberId();
    const box = object(await this.doctorCorrespondence());
    const rows = [...box.Items as unknown[], ...box.Pending as unknown[]];
    const matches = rows.flatMap(r => replyDocuments(object(r), member)).filter(f => f.documentRef === documentRef);
    const file = matches[0];
    if (matches.length !== 1 || !file.guid) throw new UpstreamError("DOCUMENT_NOT_IN_OWN_REPLIES");
    const url = new URL("/umbraco/api/OnlineCommunicationApi/ReferenceFile?guid=" + file.guid, PORTAL_ORIGIN);
    return this.#downloadClinicalDocument(url, file.name);
  }

  async #downloadClinicalDocument(url: URL, name: string) {
    const response = await this.transport.request(url, { redirect: "error" });
    if (!response.ok) { await response.body?.cancel(); throw new UpstreamError("DOCUMENT_UNAVAILABLE", response.status); }
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (mime !== "application/pdf" && mime !== "image/jpeg" && mime !== "image/png") {
      await response.body?.cancel(); throw new UpstreamError("UNSUPPORTED_DOCUMENT_FORMAT");
    }
    const bytes = Buffer.from(await readCappedBytes(response, 4 * 1024 * 1024));
    const signature = mime === "application/pdf" ? Buffer.from("%PDF-") :
      Buffer.from(mime === "image/png" ? "89504e470d0a1a0a" : "ffd8ff", "hex");
    if (!bytes.subarray(0, signature.length).equals(signature)) throw new UpstreamError("UNSUPPORTED_DOCUMENT_FORMAT");
    return { bytes, mime, name };
  }

  async #read(path: string, post = false, collection?: string): Promise<unknown> {
    return readApi(this.transport, path, post, collection);
  }
}

async function readOwnUser(transport: MeuhedetTransport) {
  const url = new URL("/api/Personal/User", PORTAL_ORIGIN);
  url.searchParams.set("currentNodeId", "2327");
  const identity = await readClinical(transport, url) as {
    LoginUser?: { Id?: unknown; IdType?: unknown };
    CurrentUser?: { Id?: unknown; IdType?: unknown; Guid?: unknown };
  };
  const login = identity.LoginUser;
  if (typeof login?.Id !== "string" || !login.Id || typeof login.IdType !== "number" || !Number.isInteger(login.IdType) ||
      identity.CurrentUser?.Id !== login.Id || identity.CurrentUser?.IdType !== login.IdType)
    throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
  return { Id: login.Id, IdType: login.IdType, Guid: identity.CurrentUser.Guid };
}

export async function readOwnMember(transport: MeuhedetTransport): Promise<AccountMemberId> {
  const user = await readOwnUser(transport);
  return { id: user.Id, idType: user.IdType };
}

/** The full calendar supplies the per-appointment Change action and old time fields. */
export async function readAppointmentCalendar(transport: MeuhedetTransport): Promise<unknown[]> {
  const calendar = await readClinical(transport, new URL("/umbraco/api/AppointmentApi/VisitsAndAppointments", PORTAL_ORIGIN), {
    method: "POST", redirect: "manual",
    headers: { "x-support-phone-appointment": "1", "x-support-awnow-appointments": "1" },
  }, "FutureAppointments") as { FutureAppointments: unknown[] };
  return calendar.FutureAppointments;
}

function localDay(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new UpstreamError("INVALID_DATE_RANGE");
  const [year, month, day] = value.split("-").map(Number);
  const result = new Date(year, month - 1, day);
  if (result.getFullYear() !== year || result.getMonth() !== month - 1 || result.getDate() !== day)
    throw new UpstreamError("INVALID_DATE_RANGE");
  return result;
}
function validCompactDay(value: string): boolean {
  try { localDay(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`); return true; }
  catch { return false; }
}
function shiftedIso(date: Date): string {
  return new Date(date.getTime() - 60_000 * date.getTimezoneOffset()).toISOString();
}

/** Also used to confirm login with the same headers as normal account reads. */
export async function readApi(transport: MeuhedetTransport, path: string, post = false, collection?: string): Promise<unknown> {
    const url = new URL("/umbraco/api/" + path, PORTAL_ORIGIN);
    return readClinical(transport, url, post ? { method: "POST", body: "{}" } : {}, ...(collection ? [collection] : []));
}
async function readClinical(transport: MeuhedetTransport, url: URL, init: RequestInit = {}, ...collections: string[]): Promise<unknown> {
    if (!transport.hasSession) throw new ReauthenticationRequired();
    url.searchParams.set("uniq_param", String(Date.now()));
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries({
      accept: "application/json, text/plain, */*",
      "content-type": "application/json",
      locale: "he-IL",
      "x-node-id": "2327",
      "x-requested-with": "XMLHttpRequest",
      "x-platform": "1",
    })) if (!headers.has(key)) headers.set(key, value);
    const response = await transport.request(url, {
      ...init,
      method: init.method ?? "GET",
      headers,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpstreamError("HTTP_ERROR", response.status);
    }
    if (!response.headers.get("content-type")?.toLowerCase().includes("json")) {
      await response.body?.cancel().catch(() => undefined);
      await transport.clearSession();
      throw new ReauthenticationRequired(response.status);
    }
    const raw = await readCapped(response);
    let value: unknown;
    try { value = JSON.parse(raw); }
    catch { throw new UpstreamError("INVALID_JSON", response.status); }
    if (value === null || typeof value !== "object") throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    if ("Message" in value) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    for (const collection of collections) {
      if (!Array.isArray((value as Record<string, unknown>)[collection]))
        throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    }
    return safeClinical(value);
}
export function connect(session: MeuhedetSession): MeuhedetClient {
  return new MeuhedetClient({ session });
}
