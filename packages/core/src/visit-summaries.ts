import { createHash } from "node:crypto";
import type { AccountMemberId } from "./patient-session";
import { object } from "./directory";

export interface VisitSummaryQuery {
  fromDate?: string;
  toDate?: string;
  doctor?: string;
  limit?: number;
}

const israelDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit",
});

function visitDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return;
  const date = value.slice(0, 10);
  if (new Date(date).toISOString().slice(0, 10) !== date) return;
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? israelDate.format(timestamp) : date;
}

function label(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

/** Use the visit identity because the portal can rotate download GUIDs between list requests. */
export function visitSummaryRows(rows: unknown[], member: AccountMemberId) {
  return rows.flatMap(value => {
    const row = object(value);
    const date = visitDate(row.date);
    if (!date) return [];
    const doctor = label(row.doctorName);
    const specialty = label(row.doctorSpec);
    const guid = typeof row.guid === "string" && /^[a-zA-Z0-9_+.%=/-]{1,512}$/.test(row.guid) ? row.guid : undefined;
    const identity = [member.id, member.idType, row.date, label(row.time), doctor, specialty, label(row.description)];
    const documentRef = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    return [{ date, doctor, specialty, guid, documentRef }];
  });
}
