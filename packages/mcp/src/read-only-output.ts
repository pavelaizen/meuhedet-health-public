import { replyDocuments, scheduledProviderIdPattern, UpstreamError, type AccountMemberId } from "@meuhedet/core";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
  return value as Record<string, unknown>;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
  return value;
}

function select(source: Record<string, unknown>, keys: readonly string[]) {
  const result: Record<string, string | number> = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value) || typeof value === "string" && value.length <= 160) result[key] = value;
  }
  return result;
}

function calendarDay(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,7})?)?$/;
function timestamp(value: unknown): boolean {
  if (typeof value !== "string" || !/^[\d-]{10}T(?:[01]\d|2[0-3]):[0-5]\d/.test(value) || !calendarDay(value.slice(0, 10))) return false;
  return Number.isFinite(Date.parse(value));
}

function labIdentifier(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && /^\d{1,32}$/.test(value)) return value;
  throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
}

export function labListOutput(value: unknown, key: "Stickers" | "Items") {
  return { [key]: array(object(value)[key]).map(item => {
    const row = object(item);
    if (!calendarDay(row.TestDate) && !timestamp(row.TestDate)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    return { ...select(row, ["InstituteName"]), TestDate: String(row.TestDate), LabCode: labIdentifier(row.LabCode), StickerId: labIdentifier(row.StickerId) };
  }) };
}

function labRecord(value: unknown) {
  const record = object(value);
  const label = select(record, ["title", "panicLevel"]);
  if (record.recordType === 3 && record.single) {
    const single = select(object(record.single), ["value", "measurementUnit", "charSign"]);
    return typeof single.value === "string" && single.value.trim() ? [{ ...label, single }] : [];
  }
  if (record.recordType === 2 && record.scale) {
    const scale = select(object(record.scale), ["value", "measurementUnit", "minRange", "maxRange", "charSign"]);
    if (typeof scale.minRange !== "number") delete scale.minRange;
    if (typeof scale.maxRange !== "number") delete scale.maxRange;
    return typeof scale.value === "number" ? [{ ...label, scale }] : [];
  }
  return [];
}

export function labDetailOutput(value: unknown) {
  return { testSections: array(object(value).testSections).map(section => {
    const source = object(section);
    return { ...select(source, ["title"]), tests: array(source.tests).map(test => ({
      records: array(object(test).records).flatMap<Record<string, unknown>>(labRecord),
    })) };
  }) };
}

export function futureAppointmentsOutput(value: unknown) {
  const items = array(object(value).FutureAppointments);
  const dates = ["DateAndTime", "AppointmentDateAndTime", "AppointmentDate"];
  return { Items: items.map(item => {
    const row = object(item);
    const fields = select(row, [...dates, "FromTime", "ProviderName", "SpecialityName", "AppointmentType", "City", "StreetName", "StreetNum"]);
    const time = fields.FromTime;
    const fromTimeValid = timestamp(time) || typeof time === "string" && clockTime.test(time);
    if (!timestamp(fields.DateAndTime) && !timestamp(fields.AppointmentDateAndTime) &&
        !(fromTimeValid && (calendarDay(fields.AppointmentDate) || timestamp(fields.AppointmentDate)))) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    if (row.ServiceType === 6 || row.ServiceType === "6") {
      if (typeof row.ServiceId === "string") {
        const labId = row.ServiceId.startsWith("6_") ? row.ServiceId : `6_${row.ServiceId}`;
        if (scheduledProviderIdPattern.test(labId)) fields.providerId = labId;
      }
      return fields;
    }
    const providerEntry = row.ProviderEntry as { Id?: unknown } | undefined;
    const serviceId = (row.ServiceType === 2 || row.ServiceType === "2") && typeof row.ServiceId === "string" ? row.ServiceId : undefined;
    const doctorServiceId = serviceId?.startsWith("2_") ? serviceId : serviceId && `2_${serviceId}`;
    const providerId = [providerEntry?.Id, doctorServiceId].find((id): id is string => typeof id === "string" && /^2_[A-Za-z0-9_-]{1,150}$/.test(id));
    if (providerId) fields.providerId = providerId;
    return fields;
  }) };
}

export function pastAppointmentsOutput(rows: unknown[], historyFrom: string, query: {
  fromDate?: string; toDate?: string; specialty?: string; doctor?: string; limit?: number;
}) {
  const from = query.fromDate && query.fromDate > historyFrom ? query.fromDate : historyFrom;
  const doctorFilter = query.doctor?.toLowerCase();
  const specialtyFilter = query.specialty?.toLowerCase();
  const matches = rows.flatMap(item => {
    const row = object(item);
    if (row.Visible !== true) return [];
    const date = typeof row.VisitDate === "string" ? row.VisitDate.slice(0, 10) : "";
    if (!calendarDay(date)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    if (date < from || (query.toDate && date > query.toDate)) return [];
    const { ProviderName: doctor, SpecialityName, ProviderSpecialityName, SubSpecialityName, LocationName: clinic } =
      select(row, ["ProviderName", "SpecialityName", "ProviderSpecialityName", "SubSpecialityName", "LocationName"]);
    const specialties = [SpecialityName, ProviderSpecialityName, SubSpecialityName];
    if (doctorFilter && !(typeof doctor === "string" && doctor.toLowerCase().includes(doctorFilter))) return [];
    if (specialtyFilter && !specialties.some(name => typeof name === "string" && name.toLowerCase().includes(specialtyFilter))) return [];
    const specialty = specialties.find(name => typeof name === "string" && name.trim());
    const clock = typeof row.VisitTime === "string" ? row.VisitTime.split("T").at(-1) : undefined;
    const time = clock && clockTime.test(clock) ? clock : "";
    return [{ date, time, doctor, specialty, clinic }];
  });
  matches.sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));
  return {
    historyFrom,
    total: matches.length,
    appointments: matches.slice(0, query.limit ?? 20).map(({ time, ...row }) => ({
      ...row, ...(time ? { time: time.slice(0, 5) } : {}),
    })),
  };
}

function ownRows(value: unknown, member: AccountMemberId) {
  return array(value).map(object).filter(row => row.CustomerId === member.id && row.CustomerIdType === member.idType);
}

export function visitReferralsOutput(value: unknown, member: AccountMemberId) {
  const rows = ownRows(object(value).Items, member);
  return { Items: rows.map(row => select(row, ["FormDate", "FormDoctorName", "FormDoctorSpec", "DocumentTypeDesc", "DocumentDescription"])) };
}

export function prescriptionHistoryOutput(value: unknown) {
  return { prescriptions: array(object(value).prescriptions).slice(0, 30).map(item => {
    const row = object(item);
    const medicines = row.medicines == null ? [] : array(row.medicines);
    return {
      ...select(row, ["doctorName", "doctorSpecialty", "createdAt", "startsAt", "endsAt"]),
      medicines: medicines.map(value => select(object(value), ["description"])),
    };
  }) };
}

function clinicalText(key: string, value: unknown) {
  if (typeof value !== "string" || !value.trim()) return {};
  if (value.length > 6000) return { [`${key}TooLong`]: true };
  return { [key]: value };
}

export function doctorCorrespondenceOutput(value: unknown, member: AccountMemberId, limit: number, actor = member) {
  const source = object(value);
  const project = (value: unknown) => ownRows(value, member).filter(row =>
    row.LoginCustomerId === actor.id && row.LoginCustomerIdType === actor.idType,
  ).slice(0, limit).map(row => {
    const status = row.SecondaryStatus == null ? undefined : select(object(row.SecondaryStatus), ["Key", "Value"]);
    const reply = row.DoctorResponse == null ? undefined : object(row.DoctorResponse);
    const request = row.CustomerPrescription == null ? undefined : object(row.CustomerPrescription);
    return {
      ...select(row, ["DateCreated", "DueDate", "ClosedDate", "Status", "DoctorNameWithDomain", "DoctorFirstName", "DoctorLastName"]),
      ...(status ? { SecondaryStatus: status } : {}),
      ...clinicalText("Request", row.CustomerReferenceRequest),
      ...clinicalText("PrescriptionRequest", request?.Request),
      ...clinicalText("DoctorReply", reply?.DetailedDesc || reply?.ShortDesc),
      documents: replyDocuments(row, member, actor).map(({ documentRef, name }) => ({ documentRef, name })),
    };
  });
  return { Items: project(source.Items), Pending: project(source.Pending) };
}
