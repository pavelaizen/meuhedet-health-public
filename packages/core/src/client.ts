import { UpstreamError } from "./errors";
import type { MeuhedetSession } from "./session";
import { MeuhedetTransport, PORTAL_ORIGIN, readCappedBytes, type TransportOptions } from "./transport";
import { replyDocuments } from "./doctor-documents";
import { object } from "./directory";
import { visitSummaryRows, type VisitSummaryQuery } from "./visit-summaries";
import { instituteResultRows, type InstituteResultQuery, type InstituteResultRange } from "./institute-results";

import { readClinical } from "./clinical";
import { readVerifiedPatient, readPatientIdentity, type AccountMemberId } from "./patient-session";

/** Account operations observed in Meuhedet's public first-party frontend. */
export class MeuhedetClient {
  readonly transport: MeuhedetTransport;
  constructor(options: TransportOptions = {}) { this.transport = new MeuhedetTransport(options); }
  async exportSession(): Promise<MeuhedetSession> { return this.transport.exportSession(); }
  async logout(): Promise<void> { await this.transport.clearSession(); }

  /** Small dashboard preview. */
  async labStickers(): Promise<unknown> {
    await this.ownMemberId();
    return readApi(this.transport, "PersonalDashboardApi/LabStickers", false, "Stickers");
  }
  /** Lab list for an explicit date window; server boundary semantics are unverified. */
  async labStickersRange(fromDate: string, toDate: string): Promise<unknown> {
    const from = localDay(fromDate);
    const to = localDay(toDate);
    if (from.getTime() > to.getTime()) throw new UpstreamError("INVALID_DATE_RANGE");
    await this.ownMemberId();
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
    await this.ownMemberId();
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
    const { selector: guid } = await readPatientIdentity(this.transport);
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
  async ownMemberId(): Promise<AccountMemberId> { return readVerifiedPatient(this.transport); }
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

  async #ownInstituteResults(range: InstituteResultRange) {
    const { fromDate, toDate } = range;
    localDay(fromDate);
    localDay(toDate);
    if (fromDate > toDate) throw new UpstreamError("INVALID_DATE_RANGE");
    // The document routes carry no patient identifier. Until the portal's delegated
    // download behavior is verified, refuse family requests instead of using the owner's results.
    const member = await this.ownMemberId();
    const binding = this.transport.patient;
    if (binding && (binding.owner.id !== member.id || binding.owner.idType !== member.idType))
      throw new UpstreamError("INSTITUTE_RESULTS_OWNER_ONLY");
    const data = await readClinical(this.transport, new URL("/api/ExaminationsApi/Search", PORTAL_ORIGIN), {
      method: "POST",
      redirect: "manual",
      body: JSON.stringify({ FromDate: fromDate + "T00:00:00.000Z", ToDate: toDate + "T23:59:59.999Z" }),
    }, "Items", "HiddenItems") as { Items: unknown[]; HiddenItems: unknown[] };
    await this.#verifyInstituteMember(member);
    return { member, rows: instituteResultRows([...data.Items, ...data.HiddenItems], member, range) };
  }

  async #verifyInstituteMember(expected: AccountMemberId) {
    const current = await this.ownMemberId();
    if (current.id !== expected.id || current.idType !== expected.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
  }

  async instituteResults({ fromDate, toDate, query, limit = 30 }: InstituteResultQuery) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new UpstreamError("INVALID_INSTITUTE_RESULTS_LIMIT");
    const { rows } = await this.#ownInstituteResults({ fromDate, toDate });
    const referenceCounts = new Map<string, number>();
    for (const { reports } of rows) for (const { documentRef } of reports)
      referenceCounts.set(documentRef, (referenceCounts.get(documentRef) ?? 0) + 1);
    const term = query?.trim().toLowerCase();
    const matches = rows.filter(row => !term ||
      [row.description, row.institute, row.doctor].some(value => value.toLowerCase().includes(term)));
    return {
      fromDate, toDate, total: matches.length,
      results: matches.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit).map(({ reports, ...row }) => ({
        ...row,
        documentRefs: reports.filter(({ documentRef }) => referenceCounts.get(documentRef) === 1).map(({ documentRef }) => documentRef),
      })),
    };
  }

  async instituteReport(documentRef: string, range: InstituteResultRange) {
    if (!/^[a-f0-9]{64}$/.test(documentRef)) throw new UpstreamError("DOCUMENT_NOT_IN_OWN_INSTITUTE_RESULTS");
    const { member, rows } = await this.#ownInstituteResults(range);
    const matches = rows.flatMap(row => row.reports).filter(report => report.documentRef === documentRef);
    if (matches.length !== 1) throw new UpstreamError("DOCUMENT_NOT_IN_OWN_INSTITUTE_RESULTS");
    const file = await this.#downloadClinicalDocument(matches[0].url, "Institute report");
    await this.#verifyInstituteMember(member);
    return file;
  }

  async doctorDocument(documentRef: string) {
    const member = await this.ownMemberId();
    const box = object(await this.doctorCorrespondence());
    const rows = [...box.Items as unknown[], ...box.Pending as unknown[]];
    const matches = rows.flatMap(r => replyDocuments(object(r), member, this.transport.patient?.owner)).filter(f => f.documentRef === documentRef);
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
export function connect(session: MeuhedetSession): MeuhedetClient {
  return new MeuhedetClient({ session });
}
