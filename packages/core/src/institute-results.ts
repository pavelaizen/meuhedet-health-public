import { createHash } from "node:crypto";
import { object } from "./directory";
import type { AccountMemberId } from "./patient-session";
import { PORTAL_ORIGIN } from "./transport";

export interface InstituteResultRange {
  fromDate: string;
  toDate: string;
}

export interface InstituteResultQuery extends InstituteResultRange {
  query?: string;
  limit?: number;
}

function label(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 240) : "";
}

function reportUrls(row: Record<string, unknown>): URL[] {
  const date = row.TestDateTimeString;
  if (row.FileExist !== true || typeof date !== "string" ||
      !/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/.test(date)) return [];
  const surface = "/umbraco/surface/ExaminationsSurface/";
  if (row.IsEKGResult === true) {
    const url = new URL(surface + "GetEKGFile", PORTAL_ORIGIN);
    url.searchParams.set("testDate", date);
    return [url];
  }
  const instituteId = row.InstitueId;
  if (row.IsInstituteResult !== true || typeof instituteId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,120}$/.test(instituteId) || !Number.isSafeInteger(row.InstituteType) ||
      !Array.isArray(row.Documents)) return [];
  const combined = row.Documents.length === 0;
  const fileNumbers = combined ? [0] : row.Documents.filter(number => Number.isSafeInteger(number) && number > 0);
  return [...new Set(fileNumbers)].map(fileNumber => {
    const url = new URL(surface + "GetInstituteFile", PORTAL_ORIGIN);
    url.searchParams.set("requestType", combined ? "3" : "1");
    url.searchParams.set("testDate", date);
    url.searchParams.set("instId", instituteId);
    url.searchParams.set("instType", String(row.InstituteType));
    url.searchParams.set("fileId", String(fileNumber));
    return url;
  });
}

export function instituteResultRows(rows: unknown[], member: AccountMemberId, range: InstituteResultRange) {
  return rows.flatMap(value => {
    const row = object(value);
    if (row.IsInstituteResult !== true && row.IsEKGResult !== true) return [];
    const date = typeof row.TestDate === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(row.TestDate)
      ? row.TestDate.slice(0, 10) : "";
    if (date < range.fromDate || date > range.toDate) return [];
    const reports = reportUrls(row).map(url => ({
      url,
      documentRef: createHash("sha256").update(JSON.stringify([
        "institute-report", member.id, member.idType, url.pathname, url.search,
      ])).digest("hex"),
    }));
    return [{ date, description: label(row.Description), institute: label(row.InstituteName), doctor: label(row.DoctorName), reports }];
  });
}
