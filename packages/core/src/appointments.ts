import { createHash } from "node:crypto";
import { UpstreamError, ReauthenticationRequired } from "./errors";
import { doctor, object, providerId, type Doctor } from "./directory";
import { MeuhedetTransport, PORTAL_ORIGIN, readCapped, type TransportOptions } from "./transport";
import { readAppointmentCalendar } from "./client";
import { readVerifiedPatient, type AccountMemberId } from "./patient-session";

export type AppointmentType = 0 | 1 | 2;
type ClinicServiceType = 2 | 6;
export const scheduledProviderIdPattern = /^(?:2_[A-Za-z0-9_-]{1,150}|6_[0-9]{1,10})$/;

function scheduledProvider(value: string): { id: string; type: ClinicServiceType } {
  if (!scheduledProviderIdPattern.test(value)) throw new UpstreamError("INVALID_PROVIDER_ID");
  return { id: value.slice(2), type: value.startsWith("6_") ? 6 : 2 };
}

export interface TimeSlot { fromTime: string; toTime: string; }
export interface AppointmentChoice { providerId: string; date: string; fromTime: string; toTime: string; }
interface NewClinicVisit<Type extends ClinicServiceType> {
  PoiId: string; PoiType: Type; Type: 0; DoctorOrganizationCode: 0; Platform: null;
  Date: string; StartTime: string; EndTime: string; Email: null; Phone: null; PrefId: null;
}
export interface PreparedAppointment {
  doctor: Doctor;
  choice: AppointmentChoice;
  body: { New: NewClinicVisit<2> };
}
export type SubmissionOutcome = "submitted_unverified" | "existing_appointment" | "outcome_uncertain";
interface ClinicIdentity {
  serviceKind?: "laboratory";
  doctor: string;
  clinic: string;
}
export interface BookingReview extends AppointmentChoice, ClinicIdentity {
  specialization: string;
  referralRequiredForFirstVisit: boolean;
  preferClinicForMoles: boolean;
}
export interface PreparedBooking {
  choice: AppointmentChoice;
  review: BookingReview;
  claimKey: string;
  body: { New: NewClinicVisit<ClinicServiceType> };
}
export type BookingOutcome = SubmissionOutcome | "booked";
export interface ReplacementChoice {
  booking: AppointmentChoice;
  oldProviderId: string;
  currentTime: string;
  oldEndTime: string;
}
export interface PreparedReplacement {
  choice: ReplacementChoice;
  claimKey: string;
  review: BookingReview & { currentTime: string; oldDoctor: string; oldClinic: string };
  body: { New: NewClinicVisit<ClinicServiceType>; Old: ExistingVisit<2> };
}
export type BookingResult = BookingOutcome | { state: "existing_appointment"; replacement: PreparedReplacement };
export interface RescheduleChoice { providerId: string; currentTime: string; newTime: string; }
export interface RescheduleReview extends RescheduleChoice, ClinicIdentity {
  endTime: string;
  referralRequiredForFirstVisit: boolean;
}
interface ExistingVisit<Type extends ClinicServiceType> {
  PoiId: string; PoiType: Type; Type: 0; DoctorOrganizationCode: 0;
  Date: string; StartTime: string; EndTime: string; ExternalProviderId: string | null;
}
export interface PreparedReschedule {
  choice: RescheduleChoice;
  claimKey: string;
  review: RescheduleReview;
  body: {
    New: NewClinicVisit<ClinicServiceType>;
    Old: ExistingVisit<ClinicServiceType> & { ExternalProviderId: string };
  };
}
export type RescheduleOutcome = "rescheduled" | "old_appointment_observed" | "outcome_uncertain";
export interface CancellationChoice { providerId: string; currentTime: string; }
export interface CancellationReview extends CancellationChoice, ClinicIdentity {}
export interface PreparedCancellation {
  choice: CancellationChoice;
  review: CancellationReview;
  claimKey: string;
  bookingClaimKey?: string;
  body: { Deleted: ExistingVisit<ClinicServiceType> & { Platform: null; Email: null; Phone: null } };
}
export type CancellationOutcome = "cancelled" | "old_appointment_observed" | "outcome_uncertain";

export function calendarDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
    throw new UpstreamError("INVALID_APPOINTMENT_DATE");
}
function slot(value: unknown): TimeSlot {
  const v = object(value);
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/;
  if (typeof v.fromTime !== "string" || typeof v.toTime !== "string" || !iso.test(v.fromTime) || !iso.test(v.toTime) ||
      !Number.isFinite(Date.parse(v.fromTime)) || !Number.isFinite(Date.parse(v.toTime)))
    throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
  return { fromTime: v.fromTime, toTime: v.toTime };
}

/** Match the portal's moment formatting in Israel rather than the server's local timezone. */
export function jerusalemValue(value: string): string {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const wallAt = (utc: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(utc)).map(p => [p.type, p.value]));
    return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  };
  // The portal's old appointment clock times use year 1, when Israel's offset was not a whole minute.
  const offsetAt = (utc: number) => Date.parse(wallAt(utc) + "Z") - Math.floor(utc / 1000) * 1000;
  const suffix = (offset: number) => `${offset < 0 ? "-" : "+"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
  if (!hasZone) {
    const wall = value.slice(0, 19);
    const utc = Date.parse(wall + "Z");
    if (!Number.isFinite(utc)) throw new UpstreamError("INVALID_APPOINTMENT_DATE");
    const offset = offsetAt(utc - offsetAt(utc));
    if (wallAt(utc - offset) !== wall) throw new UpstreamError("INVALID_APPOINTMENT_DATE");
    return wall + suffix(Math.trunc(offset / 60_000));
  }
  const utc = Date.parse(value);
  if (!Number.isFinite(utc)) throw new UpstreamError("INVALID_APPOINTMENT_DATE");
  return wallAt(utc) + suffix(Math.trunc(offsetAt(utc) / 60_000));
}

function clinicWizard(value: unknown, id: string, action: "create" | "booking" | "reschedule" | "cancel" = "create", serviceType: ClinicServiceType = 2) {
  const context = object(value);
  const session = object(context.session), details = object(context.details), meta = object(context.meta), markers = object(context.markers);
  const prevalidation = session.prevalidation;
  const validation = prevalidation && typeof prevalidation === "object" && !Array.isArray(prevalidation)
    ? object(prevalidation) : undefined;
  const validPrevalidation = prevalidation === null || validation &&
    validation.valid === true && (validation.block === undefined || validation.block === false) &&
    (validation.message === undefined || validation.message === null || validation.message === "");
  const noBilling = meta.billing == null || typeof meta.billing === "object" && !Array.isArray(meta.billing) && object(meta.billing).required === false;
  if (meta.messages != null && (typeof meta.messages !== "object" || Array.isArray(meta.messages)))
    throw new UpstreamError("UNSUPPORTED_APPOINTMENT_FLOW");
  const messages = (meta.messages ?? {}) as Record<string, unknown>;
  const group = messages.group;
  const groupText = typeof group === "string" ? group.replace(/<[^>]*>/g, " ").replace(/&nbsp;|\s+/g, " ").trim() : "";
  const referralRequiredForFirstVisit = action !== "create" &&
    groupText === "בביקור ראשון לרופא/ה יש להצטייד בהפניה מרופא/ה מטפל/ת.";
  const supportsClinicVideoNotice = action === "booking" || action === "cancel";
  const preferClinicForMoles = supportsClinicVideoNotice &&
    groupText === "אם מדובר בביקור וידאו או טלפוני שמטרתו התייעצות לגבי שומות – אנחנו ממליצים על ביקור במרפאה.";
  const formatTitle = "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: ";
  // Booking explicitly selects and reviews a clinic slot when the portal offers several formats.
  const allowedTypes = Array.isArray(session.allowedTypes) ? session.allowedTypes : [];
  const formatOptions = [...allowedTypes].sort().join("_");
  const clinicSelection = action === "booking" && serviceType === 2 &&
    allowedTypes.every(type => type === 0 || type === 1 || type === 2) &&
    ["0_1", "0_2", "0_1_2"].includes(formatOptions) &&
    messages.aptType === formatTitle + formatOptions;
  // Clinic-only booking and cancellation forms can include title 99 without a subtype selection step.
  const clinicOnlyDoctorForm = (action === "booking" || action === "cancel") && serviceType === 2 &&
    allowedTypes.length === 1 && allowedTypes[0] === 0 &&
    markers.requireUserAptSelection === false && messages.aptType === formatTitle + "0";
  const supportedMessages = Object.entries(messages).every(([key, message]) => {
    if (key !== "group" && key !== "aptType" && key !== "subType") return false;
    if (message === null || message === "") return true;
    if (key === "group") return referralRequiredForFirstVisit || preferClinicForMoles;
    if (key === "subType") return clinicOnlyDoctorForm && message === formatTitle + "99";
    if (action === "create") return false;
    return message === formatTitle + "0" || clinicSelection || supportsClinicVideoNotice &&
      message === formatTitle + "0_1" && Array.isArray(session.allowedTypes) && session.allowedTypes.includes(1);
  });
  if (session.id !== id || session.type !== serviceType || session.appointmentType !== 0 ||
      !Array.isArray(session.allowedTypes) || !session.allowedTypes.includes(0) || details.organizationCode !== 0 ||
      !validPrevalidation || markers.restricted !== false || !noBilling || !supportedMessages ||
      meta.disclaimer !== null || !Array.isArray(context.steps) ||
      action === "booking" && markers.requireUserAptSelection === true && !clinicSelection ||
      serviceType === 6 && markers.requireUserAptSelection !== false)
    throw new UpstreamError("UNSUPPORTED_APPOINTMENT_FLOW");
  const blocks = context.steps.flatMap(value => {
    const step = object(value);
    if (!Array.isArray(step.blocks)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    return step.blocks;
  });
  const clinicBlocks = action === "cancel" ? ["cancel.block"] : ["details.block", "datepicker.block", "summary.block"];
  if (blocks.length !== clinicBlocks.length || blocks.some((block, index) => block !== clinicBlocks[index]))
    throw new UpstreamError("UNSUPPORTED_APPOINTMENT_FLOW");
  return { referralRequiredForFirstVisit, preferClinicForMoles, details };
}

function matchesVisit(row: Record<string, unknown>, id: string, time: string, serviceType: ClinicServiceType = 2): boolean {
  return matchesClinicProvider(row, id, serviceType) && row.AppointmentDateAndTime === time;
}

function matchesClinicProvider(row: Record<string, unknown>, id: string, serviceType: ClinicServiceType = 2): boolean {
  return (row.ServiceId === id || row.ServiceId === `${serviceType}_${id}`) && row.ServiceType === serviceType && row.AppointmentType === 0;
}

function visitClaimKey(owner: AccountMemberId, id: string, time: string, serviceType: ClinicServiceType = 2): string {
  // Preserve the shared doctor transfer and cancellation key for existing attempts.
  const action = serviceType === 6 ? "reschedule-laboratory" : "reschedule";
  return createHash("sha256").update(JSON.stringify([action, owner.id, owner.idType, id, time])).digest("hex");
}

function bookingClaimKey({ providerId, date, fromTime, toTime }: AppointmentChoice, delegate?: AccountMemberId): string {
  const slot = [providerId, date, fromTime, toTime];
  return createHash("sha256").update(JSON.stringify(delegate ? ["family-booking", delegate.id, delegate.idType, ...slot] : slot)).digest("hex");
}

function existingVisit<Type extends ClinicServiceType>(
  rows: Record<string, unknown>[], id: string, time: string, action: "reschedule" | "cancel" | "replace", serviceType: Type,
): ExistingVisit<Type> {
  const matches = rows.filter(row => matchesVisit(row, id, time, serviceType));
  const old = matches[0];
  const actionCode = action === "cancel" ? 3 : 2;
  if (matches.length !== 1 || !Array.isArray(old.AvailableActions) || !old.AvailableActions.includes(actionCode) ||
      old.IsExternalAppointment !== false || old.AppointmentTimePassed !== false ||
      old.DoctorOrganizationCode !== 0 || old.AppointmentDate !== time.slice(0, 10) + "T00:00:00" ||
      typeof old.FromTime !== "string" || old.FromTime !== "0001-01-01" + time.slice(10, 19) ||
      typeof old.ToTime !== "string" || !/^0001-01-01T\d{2}:\d{2}:\d{2}$/.test(old.ToTime) || old.ToTime <= old.FromTime ||
      (old.ExternalAppointmentId != null || action === "reschedule") &&
        (typeof old.ExternalAppointmentId !== "string" || old.ExternalAppointmentId.length > 256))
    throw new UpstreamError(action === "cancel" ? "APPOINTMENT_CANCELLATION_UNAVAILABLE" : "APPOINTMENT_CHANGE_UNAVAILABLE");
  return { PoiId: id, PoiType: serviceType, Type: 0, DoctorOrganizationCode: 0,
    Date: jerusalemValue(old.AppointmentDate as string), StartTime: jerusalemValue(old.FromTime),
    EndTime: jerusalemValue(old.ToTime), ExternalProviderId: typeof old.ExternalAppointmentId === "string" ? old.ExternalAppointmentId : null };
}

function clinicNew<Type extends ClinicServiceType>(id: string, date: string, time: TimeSlot, serviceType: Type): NewClinicVisit<Type> {
  return { PoiId: id, PoiType: serviceType, Type: 0, DoctorOrganizationCode: 0, Platform: null,
    Date: jerusalemValue(date + "T00:00:00"), StartTime: jerusalemValue(time.fromTime),
    EndTime: jerusalemValue(time.toTime), Email: null, Phone: null, PrefId: null };
}

export class MeuhedetAppointmentClient {
  readonly transport: MeuhedetTransport;
  private readonly prepared = new WeakMap<PreparedAppointment, string>();
  private readonly bookings = new WeakMap<PreparedBooking, { fingerprint: string; owner: AccountMemberId }>();
  private readonly replacements = new WeakMap<PreparedReplacement, { fingerprint: string; owner: AccountMemberId }>();
  private readonly reschedules = new WeakMap<PreparedReschedule, { fingerprint: string; owner: AccountMemberId }>();
  private readonly cancellations = new WeakMap<PreparedCancellation, { fingerprint: string; owner: AccountMemberId }>();
  constructor(options: TransportOptions & { allowBooking?: boolean; allowReschedule?: boolean; allowCancellation?: boolean } = {}) {
    this.transport = new MeuhedetTransport(options);
    this.allowBooking = options.allowBooking === true;
    this.allowReschedule = options.allowReschedule === true;
    this.allowCancellation = options.allowCancellation === true;
    this.now = options.now ?? Date.now;
  }
  private readonly allowBooking: boolean;
  private readonly allowReschedule: boolean;
  private readonly allowCancellation: boolean;
  private readonly now: () => number;
  exportSession() { return this.transport.exportSession(); }
  private async read(path: string): Promise<unknown> {
    if (!this.transport.hasSession) throw new ReauthenticationRequired();
    const url = new URL(path, PORTAL_ORIGIN); url.searchParams.set("uniq_param", String(Date.now()));
    const response = await this.transport.request(url, { headers: {
      accept: "application/json, text/plain, */*", locale: "he-IL", "x-node-id": "2327", "x-requested-with": "XMLHttpRequest", "x-platform": "1",
    } });
    if (!response.ok) { await response.body?.cancel(); throw new UpstreamError("HTTP_ERROR", response.status); }
    if (!response.headers.get("content-type")?.includes("json")) { await response.body?.cancel(); throw new ReauthenticationRequired(response.status); }
    let data: unknown;
    try { data = JSON.parse(await readCapped(response)); }
    catch { throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE"); }
    if (data && typeof data === "object" && ("Message" in data || "ModelState" in data)) throw new UpstreamError("APPOINTMENT_READ_REJECTED");
    return data;
  }
  private async appointmentClinic({ id, type }: ReturnType<typeof scheduledProvider>, action: "booking" | "reschedule" | "cancel") {
    const doctorId = "2_" + id;
    const provider = type === 2
      ? doctor(await this.read(`/umbraco/api/IndexSearchApi/RecordIndexSearch?poiType=2&id=${encodeURIComponent(doctorId)}&calcDistance=false`))
      : undefined;
    if (provider && (provider.id !== doctorId || provider.organizationCode !== 0 || action !== "cancel" && !provider.onlineAppointments))
      throw new UpstreamError("UNSUPPORTED_APPOINTMENT_FLOW");
    const servicePath = `${type}/${encodeURIComponent(id)}/0`;
    const mode = action === "cancel" ? "delete" : "create";
    const { details, ...notices } = clinicWizard(
      await this.read(`/api/appointment/start/${servicePath}/${mode}`), id, action, type,
    );
    if (provider) {
      return { servicePath, notices, specialization: provider.specialization,
        identity: { doctor: provider.name, clinic: [provider.address, provider.city].filter(Boolean).join(", ") } };
    }
    const { name, fullAddress } = details;
    if (typeof name !== "string" || !name.trim() || name.length > 160 || /[\r\n]/.test(name) ||
        typeof fullAddress !== "string" || !fullAddress.trim() || fullAddress.length > 160 || /[\r\n]/.test(fullAddress))
      throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    const identity: ClinicIdentity = { doctor: name, clinic: fullAddress, serviceKind: "laboratory" };
    return { servicePath, notices, specialization: "", identity };
  }
  async availability(id: string, date: string, appointmentType: AppointmentType, scope: "month" | "day") {
    if (this.transport.patient) await readVerifiedPatient(this.transport);
    const provider = scheduledProvider(id);
    calendarDate(date);
    if (![0, 1, 2].includes(appointmentType) || !["month", "day"].includes(scope) || provider.type === 6 && appointmentType !== 0)
      throw new UpstreamError("INVALID_APPOINTMENT_QUERY");
    const [year, month, day] = date.split("-").map(Number);
    const params = new URLSearchParams({ month: String(month), year: String(year) });
    if (scope === "day") params.set("day", String(day));
    const upstreamId = provider.type === 6 ? provider.id : id;
    const result = await this.read(`/api/appointment/${scope === "month" ? "monthly" : "daily"}/${provider.type}/${encodeURIComponent(upstreamId)}/${appointmentType}?${params}`);
    if (!Array.isArray(result)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    if (this.transport.patient) await readVerifiedPatient(this.transport);
    if (scope === "day") return { scope, providerId: id, date, appointmentType, slots: result.map(slot) };
    return { scope, providerId: id, date, appointmentType, days: result.map(value => {
      const v = object(value);
      if (typeof v.day !== "string" || typeof v.available !== "boolean") throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
      calendarDate(v.day.slice(0, 10));
      return { date: v.day.slice(0, 10), available: v.available };
    }) };
  }
  async prepare(choice: AppointmentChoice): Promise<PreparedAppointment> {
    providerId(choice.providerId); calendarDate(choice.date);
    slot(choice);
    const provider = doctor(await this.read(`/umbraco/api/IndexSearchApi/RecordIndexSearch?poiType=2&id=${encodeURIComponent(choice.providerId)}&calcDistance=false`));
    if (provider.id !== choice.providerId || !provider.onlineAppointments || provider.organizationCode !== 0)
      throw new UpstreamError("UNSUPPORTED_APPOINTMENT_FLOW");
    clinicWizard(await this.read(`/api/appointment/start/2/${encodeURIComponent(choice.providerId)}/0/create`), choice.providerId);
    const available = await this.availability(choice.providerId, choice.date, 0, "day");
    if (!available.slots?.some(s => s.fromTime === choice.fromTime && s.toTime === choice.toTime)) throw new UpstreamError("APPOINTMENT_SLOT_UNAVAILABLE");
    const prepared: PreparedAppointment = { doctor: provider, choice: { ...choice },
      body: { New: clinicNew(provider.id, choice.date, choice, 2) } };
    this.prepared.set(prepared, JSON.stringify(prepared));
    return prepared;
  }

  async prepareReschedule(choice: RescheduleChoice): Promise<PreparedReschedule> {
    const { id: serviceId, type: serviceType } = scheduledProvider(choice.providerId);
    const { currentTime, newTime } = choice;
    const now = this.now();
    const currentStart = Date.parse(currentTime), newStart = Date.parse(newTime);
    if (jerusalemValue(currentTime) !== currentTime || jerusalemValue(newTime) !== newTime ||
        currentStart <= now || newStart <= now || newStart === currentStart)
      throw new UpstreamError("INVALID_RESCHEDULE_TIMES");
    const owner = await readVerifiedPatient(this.transport);
    const rows = (await readAppointmentCalendar(this.transport)).map(object);
    const old = existingVisit(rows, serviceId, currentTime, "reschedule", serviceType);
    if (old.ExternalProviderId === null || rows.some(row => matchesVisit(row, serviceId, newTime, serviceType)))
      throw new UpstreamError("APPOINTMENT_CHANGE_UNAVAILABLE");
    const { servicePath, identity, notices } = await this.appointmentClinic({ id: serviceId, type: serviceType }, "reschedule");
    const date = newTime.slice(0, 10);
    const query = new URLSearchParams({ month: String(Number(date.slice(5, 7))), year: date.slice(0, 4), day: String(Number(date.slice(8))) });
    const daily = await this.read(`/api/appointment/daily/${servicePath}?${query}`);
    if (!Array.isArray(daily)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    const slots = daily.map(slot).filter(candidate => jerusalemValue(candidate.fromTime) === newTime);
    if (slots.length !== 1 || Date.parse(slots[0].toTime) <= Date.parse(newTime) ||
        jerusalemValue(slots[0].toTime).slice(0, 10) !== date)
      throw new UpstreamError("APPOINTMENT_SLOT_UNAVAILABLE");
    const newSlot = clinicNew(serviceId, date, slots[0], serviceType);
    const prepared: PreparedReschedule = {
      choice: { providerId: choice.providerId, currentTime, newTime },
      claimKey: visitClaimKey(owner, serviceId, currentTime, serviceType),
      review: { providerId: choice.providerId, currentTime, newTime, endTime: newSlot.EndTime, ...identity,
        referralRequiredForFirstVisit: notices.referralRequiredForFirstVisit },
      body: { New: newSlot, Old: { ...old, ExternalProviderId: old.ExternalProviderId } },
    };
    this.reschedules.set(prepared, { fingerprint: JSON.stringify(prepared), owner });
    return prepared;
  }

  async prepareBooking(choice: AppointmentChoice): Promise<PreparedBooking> {
    const { date, fromTime, toTime } = choice;
    const { id: serviceId, type: serviceType } = scheduledProvider(choice.providerId);
    calendarDate(date);
    slot(choice);
    if (jerusalemValue(fromTime) !== fromTime || jerusalemValue(toTime) !== toTime ||
        fromTime.slice(0, 10) !== date || toTime.slice(0, 10) !== date ||
        Date.parse(fromTime) <= this.now() || Date.parse(toTime) <= Date.parse(fromTime))
      throw new UpstreamError("INVALID_BOOKING_TIMES");
    const owner = await readVerifiedPatient(this.transport);
    const current = (await readAppointmentCalendar(this.transport)).map(object);
    if (current.some(row => matchesClinicProvider(row, serviceId, serviceType))) throw new UpstreamError("APPOINTMENT_ALREADY_PRESENT");
    const { servicePath, identity, specialization, notices } = await this.appointmentClinic({ id: serviceId, type: serviceType }, "booking");
    const query = new URLSearchParams({ month: String(Number(date.slice(5, 7))), year: date.slice(0, 4), day: String(Number(date.slice(8))) });
    const daily = await this.read(`/api/appointment/daily/${servicePath}?${query}`);
    if (!Array.isArray(daily)) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE");
    const exact = daily.map(slot).filter(candidate =>
      jerusalemValue(candidate.fromTime) === fromTime && jerusalemValue(candidate.toTime) === toTime);
    if (exact.length !== 1) throw new UpstreamError("APPOINTMENT_SLOT_UNAVAILABLE");
    const prepared: PreparedBooking = {
      choice: { providerId: choice.providerId, date, fromTime, toTime },
      review: { providerId: choice.providerId, date, fromTime, toTime, ...identity, specialization, ...notices },
      claimKey: bookingClaimKey(choice, this.transport.patient?.selector ? owner : undefined),
      body: { New: clinicNew(serviceId, date, choice, serviceType) },
    };
    this.bookings.set(prepared, { owner, fingerprint: JSON.stringify(prepared) });
    return prepared;
  }

  /** The caller must obtain exact human approval and hold the durable slot claim before submitting. */
  async submitBooking(prepared: PreparedBooking, signal?: AbortSignal): Promise<BookingResult> {
    if (!this.allowBooking) throw new UpstreamError("BOOKING_DISABLED");
    const original = this.bookings.get(prepared);
    if (!original || original.fingerprint !== JSON.stringify(prepared))
      throw new UpstreamError("BOOKING_PREPARATION_INVALID");
    this.bookings.delete(prepared);
    const fresh = await this.prepareBooking(prepared.choice);
    const refreshed = this.bookings.get(fresh);
    if (original.fingerprint !== refreshed?.fingerprint || original.owner.id !== refreshed.owner.id ||
        original.owner.idType !== refreshed.owner.idType)
      throw new UpstreamError("BOOKING_PROPOSAL_CHANGED");
    this.bookings.delete(fresh);
    const currentOwner = await readVerifiedPatient(this.transport);
    if (currentOwner.id !== original.owner.id || currentOwner.idType !== original.owner.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    if (signal?.aborted) throw new UpstreamError("BOOKING_CANCELLED");
    const outcome = await this.sendBooking(fresh.body);
    try {
      const owner = await readVerifiedPatient(this.transport);
      if (owner.id !== original.owner.id || owner.idType !== original.owner.idType) return "outcome_uncertain";
      const rows = (await readAppointmentCalendar(this.transport)).map(object);
      const { PoiId, PoiType } = fresh.body.New;
      const matching = rows.filter(row => matchesVisit(row, PoiId, fresh.choice.fromTime, PoiType)).length;
      if (matching === 1) return "booked";
      if (matching > 1) return "outcome_uncertain";
      if (typeof outcome === "object") {
        if (this.allowReschedule && PoiType === 2) {
          try {
            const conflict = object(outcome.conflict);
            const oldId = typeof conflict.poiId === "string" || Number.isSafeInteger(conflict.poiId) ? String(conflict.poiId) : "";
            const oldProviderId = oldId.startsWith("2_") ? oldId : "2_" + oldId;
            const day = typeof conflict.appointmentDate === "string" ? conflict.appointmentDate.slice(0, 10) : "";
            const localTime = (value: unknown) => {
              if (typeof value !== "string" || !/^\d{2}:\d{2}(?::\d{2})?$/.test(value))
                throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
              return jerusalemValue(day + "T" + (value.length === 5 ? value + ":00" : value));
            };
            calendarDate(day);
            if (conflict.poiType !== 2 || conflict.appointmentType !== 0)
              throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
            const replacement = await this.prepareReplacement({ booking: fresh.choice, oldProviderId,
              currentTime: localTime(conflict.startTime), oldEndTime: localTime(conflict.endTime) });
            return { state: "existing_appointment", replacement };
          } catch { /* A conflict without one verified, eligible old appointment is not a replacement proposal. */ }
        }
        return "existing_appointment";
      }
      return outcome;
    } catch {
      return "outcome_uncertain";
    }
  }

  /** Read back the old visit and validate the new clinic slot before offering a replacement. */
  async prepareReplacement(choice: ReplacementChoice): Promise<PreparedReplacement> {
    if (!this.allowBooking || !this.allowReschedule) throw new UpstreamError("REPLACEMENT_DISABLED");
    const previous = scheduledProvider(choice.oldProviderId);
    if (previous.type !== 2 || !choice.booking.providerId.startsWith("2_") ||
        choice.oldProviderId === choice.booking.providerId || Date.parse(choice.currentTime) <= this.now())
      throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
    const owner = await readVerifiedPatient(this.transport);
    const rows = (await readAppointmentCalendar(this.transport)).map(object);
    const old = existingVisit(rows, previous.id, choice.currentTime, "replace", 2);
    const row = rows.find(row => matchesVisit(row, previous.id, choice.currentTime))!;
    const oldEnd = jerusalemValue(choice.currentTime.slice(0, 10) + String(row.ToTime).slice(10, 19));
    if (oldEnd !== choice.oldEndTime) throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
    const confirmedProvider = doctor(await this.read(`/umbraco/api/IndexSearchApi/RecordIndexSearch?poiType=2&id=${encodeURIComponent(choice.oldProviderId)}&calcDistance=false`));
    if (confirmedProvider.id !== choice.oldProviderId || confirmedProvider.organizationCode !== 0)
      throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
    const booking = await this.prepareBooking(choice.booking);
    const bookingOwner = this.bookings.get(booking)?.owner;
    if (bookingOwner?.id !== owner.id || bookingOwner.idType !== owner.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    this.bookings.delete(booking);
    const prepared: PreparedReplacement = {
      choice: { ...choice, booking: { ...booking.choice } },
      claimKey: visitClaimKey(owner, previous.id, choice.currentTime),
      review: { ...booking.review, currentTime: choice.currentTime, oldDoctor: confirmedProvider.name,
        oldClinic: [confirmedProvider.address, confirmedProvider.city].filter(Boolean).join(", ") },
      body: { New: booking.body.New,
        Old: { ...old, StartTime: choice.currentTime, EndTime: oldEnd, ExternalProviderId: "" } },
    };
    this.replacements.set(prepared, { owner, fingerprint: JSON.stringify(prepared) });
    return prepared;
  }

  /** Called after an explicit replacement approval and a durable claim on the original visit. */
  async submitReplacement(prepared: PreparedReplacement, signal?: AbortSignal): Promise<RescheduleOutcome> {
    if (!this.allowBooking || !this.allowReschedule) throw new UpstreamError("REPLACEMENT_DISABLED");
    const approved = this.replacements.get(prepared);
    if (!approved || approved.fingerprint !== JSON.stringify(prepared))
      throw new UpstreamError("REPLACEMENT_PROPOSAL_CHANGED");
    this.replacements.delete(prepared);
    const owner = await readVerifiedPatient(this.transport);
    if (owner.id !== approved.owner.id || owner.idType !== approved.owner.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    if (signal?.aborted) throw new UpstreamError("RESCHEDULE_CANCELLED");
    await this.sendVisitChange("update", prepared.body);
    try {
      const member = await readVerifiedPatient(this.transport);
      if (member.id !== owner.id || member.idType !== owner.idType) return "outcome_uncertain";
      const rows = (await readAppointmentCalendar(this.transport)).map(object);
      const oldCount = rows.filter(row => matchesVisit(row, prepared.body.Old.PoiId, prepared.choice.currentTime)).length;
      const newCount = rows.filter(row => matchesVisit(row, prepared.body.New.PoiId, prepared.choice.booking.fromTime)).length;
      if (oldCount === 0 && newCount === 1) return "rescheduled";
      if (oldCount === 1 && newCount === 0) return "old_appointment_observed";
    } catch { /* Reconcile the calendar before attempting another change. */ }
    return "outcome_uncertain";
  }

  /** The caller must obtain human approval and hold a durable attempt claim before invoking this. */
  async submitReschedule(prepared: PreparedReschedule, signal?: AbortSignal): Promise<RescheduleOutcome> {
    if (!this.allowReschedule) throw new UpstreamError("RESCHEDULE_DISABLED");
    const original = this.reschedules.get(prepared);
    if (!original || original.fingerprint !== JSON.stringify(prepared))
      throw new UpstreamError("RESCHEDULE_PREPARATION_INVALID");
    this.reschedules.delete(prepared);
    const fresh = await this.prepareReschedule(prepared.choice);
    const refreshed = this.reschedules.get(fresh);
    if (original.fingerprint !== refreshed?.fingerprint || original.owner.id !== refreshed.owner.id ||
        original.owner.idType !== refreshed.owner.idType)
      throw new UpstreamError("RESCHEDULE_PROPOSAL_CHANGED");
    this.reschedules.delete(fresh);
    const ownerBeforeUpdate = await readVerifiedPatient(this.transport);
    if (ownerBeforeUpdate.id !== original.owner.id || ownerBeforeUpdate.idType !== original.owner.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    if (signal?.aborted) throw new UpstreamError("RESCHEDULE_CANCELLED");
    await this.sendVisitChange("update", fresh.body);
    try {
      const owner = await readVerifiedPatient(this.transport);
      if (owner.id !== original.owner.id || owner.idType !== original.owner.idType) return "outcome_uncertain";
      const rows = (await readAppointmentCalendar(this.transport)).map(object);
      const { currentTime, newTime } = fresh.choice;
      const { PoiId, PoiType } = fresh.body.Old;
      const oldCount = rows.filter(row => matchesVisit(row, PoiId, currentTime, PoiType)).length;
      const newCount = rows.filter(row => matchesVisit(row, PoiId, newTime, PoiType)).length;
      if (oldCount === 0 && newCount === 1) return "rescheduled";
      if (oldCount === 1 && newCount === 0) return "old_appointment_observed";
    } catch {
      // Balance of the calendar cannot be verified. The caller's durable claim still blocks retry.
    }
    return "outcome_uncertain";
  }

  async prepareCancellation(choice: CancellationChoice): Promise<PreparedCancellation> {
    const { currentTime } = choice;
    const { id: serviceId, type: serviceType } = scheduledProvider(choice.providerId);
    if (jerusalemValue(currentTime) !== currentTime || Date.parse(currentTime) <= this.now())
      throw new UpstreamError("INVALID_CANCELLATION_TIME");
    const owner = await readVerifiedPatient(this.transport);
    const rows = (await readAppointmentCalendar(this.transport)).map(object);
    const deleted = existingVisit(rows, serviceId, currentTime, "cancel", serviceType);
    const { identity } = await this.appointmentClinic({ id: serviceId, type: serviceType }, "cancel");
    const date = currentTime.slice(0, 10);
    const prepared: PreparedCancellation = {
      choice: { providerId: choice.providerId, currentTime },
      review: { providerId: choice.providerId, currentTime, ...identity },
      claimKey: visitClaimKey(owner, serviceId, currentTime, serviceType),
      bookingClaimKey: bookingClaimKey({
        providerId: choice.providerId, date, fromTime: currentTime, toTime: jerusalemValue(date + deleted.EndTime.slice(10, 19)),
      }, this.transport.patient?.selector ? owner : undefined),
      body: { Deleted: { ...deleted, Platform: null, Email: null, Phone: null } },
    };
    this.cancellations.set(prepared, { fingerprint: JSON.stringify(prepared), owner });
    return prepared;
  }

  /** The caller must obtain human approval and hold the old visit's durable attempt claim. */
  async submitCancellation(prepared: PreparedCancellation, signal?: AbortSignal): Promise<CancellationOutcome> {
    if (!this.allowCancellation) throw new UpstreamError("CANCELLATION_DISABLED");
    const original = this.cancellations.get(prepared);
    if (!original || original.fingerprint !== JSON.stringify(prepared))
      throw new UpstreamError("CANCELLATION_PREPARATION_INVALID");
    this.cancellations.delete(prepared);
    const fresh = await this.prepareCancellation(prepared.choice);
    const refreshed = this.cancellations.get(fresh);
    if (original.fingerprint !== refreshed?.fingerprint || original.owner.id !== refreshed.owner.id ||
        original.owner.idType !== refreshed.owner.idType)
      throw new UpstreamError("CANCELLATION_PROPOSAL_CHANGED");
    this.cancellations.delete(fresh);
    const currentOwner = await readVerifiedPatient(this.transport);
    if (currentOwner.id !== original.owner.id || currentOwner.idType !== original.owner.idType)
      throw new UpstreamError("ACCOUNT_CONTEXT_MISMATCH");
    if (signal?.aborted) throw new UpstreamError("CANCELLATION_ABORTED");
    await this.sendVisitChange("delete", fresh.body);
    try {
      const owner = await readVerifiedPatient(this.transport);
      if (owner.id !== original.owner.id || owner.idType !== original.owner.idType) return "outcome_uncertain";
      const rows = (await readAppointmentCalendar(this.transport)).map(object);
      const { PoiId, PoiType } = fresh.body.Deleted;
      const count = rows.filter(row => matchesVisit(row, PoiId, fresh.choice.currentTime, PoiType)).length;
      if (count === 0) return "cancelled";
      if (count === 1) return "old_appointment_observed";
    } catch {
      // The calendar was unavailable or could not be matched to the signed-in member.
    }
    return "outcome_uncertain";
  }

  private async sendVisitChange(action: "update" | "delete", body: object): Promise<void> {
    try {
      const response = await this.transport.request(new URL("/api/appointment/" + action, PORTAL_ORIGIN), {
        method: "POST", redirect: "manual", body: JSON.stringify(body), headers: {
          "content-type": "application/json", accept: "application/json", locale: "he-IL",
          "x-node-id": "2327", "x-requested-with": "XMLHttpRequest", "x-platform": "1",
        },
      });
      await response.body?.cancel();
    } catch {
      // A lost response can still mean the write succeeded. Reconcile from the calendar, without retry.
    }
  }

  /** Called only after host-mediated approval and a durable duplicate-prevention claim. Never retried. */
  async submit(prepared: PreparedAppointment): Promise<SubmissionOutcome> {
    if (!this.allowBooking) throw new UpstreamError("BOOKING_DISABLED");
    if (this.prepared.get(prepared) !== JSON.stringify(prepared)) throw new UpstreamError("BOOKING_PREPARATION_INVALID");
    this.prepared.delete(prepared);
    const outcome = await this.sendBooking(prepared.body);
    return typeof outcome === "object" ? "existing_appointment" : outcome;
  }
  private async sendBooking(body: PreparedBooking["body"]): Promise<SubmissionOutcome | { conflict: unknown }> {
    const url = new URL("/api/appointment/create?session=undefined", PORTAL_ORIGIN);
    try {
      const response = await this.transport.request(url, { method: "POST", redirect: "manual", body: JSON.stringify(body), headers: {
        "content-type": "application/json", accept: "application/json", locale: "he-IL", "x-node-id": "2327", "x-requested-with": "XMLHttpRequest", "x-platform": "1",
      } });
      if (!response.ok || !response.headers.get("content-type")?.includes("json")) { await response.body?.cancel(); return "outcome_uncertain"; }
      const result = object(JSON.parse(await readCapped(response)));
      if ("Message" in result || "ModelState" in result || "error" in result) return "outcome_uncertain";
      if (result.existingAppointment) return { conflict: result.existingAppointment };
      return "submitted_unverified";
    } catch { return "outcome_uncertain"; }
  }
}
