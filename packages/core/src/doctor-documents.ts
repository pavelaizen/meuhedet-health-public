import { createHash } from "node:crypto";
import type { AccountMemberId } from "./patient-session";
import { object } from "./directory";
import { UpstreamError } from "./errors";

export function replyDocuments(row: Record<string, unknown>, member: AccountMemberId, actor = member) {
  if (row.CustomerId !== member.id || row.CustomerIdType !== member.idType ||
      row.LoginCustomerId !== actor.id || row.LoginCustomerIdType !== actor.idType || !row.DoctorResponse) return [];
  const files = object(row.DoctorResponse).Files;
  if (files == null) return [];
  if (!Array.isArray(files)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
  return files.map(object).filter(f => f.CustomerId === member.id && f.CustomerIdType === member.idType)
    .map(f => {
      const name = typeof f.Name === "string" ? f.Name.slice(0, 200) : "";
      if (typeof f.Guid !== "string" || !/^[a-zA-Z0-9_+.%=/-]{1,512}$/.test(f.Guid) ||
          !Number.isSafeInteger(row.CrmId) || typeof f.FormId !== "string" || !f.FormId ||
          f.CrmId !== row.CrmId || !Number.isSafeInteger(f.SiteId) || !Number.isSafeInteger(f.SourceSystem))
        return { name };
      // The portal reissues Guid on each list read. Resolve the stable form identity to the current Guid.
      const identity = [member.id, member.idType, row.CrmId, f.SiteId, f.SourceSystem, f.FormId];
      const documentRef = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
      return { documentRef, guid: f.Guid, name };
    });
}
