import { expect, it, vi } from "vitest";
import { CookieJar } from "tough-cookie";
import { createHash } from "node:crypto";
import { MeuhedetAppointmentClient } from "../src/appointments";

const provider = {
  Id: "2_demo", Type: 2, Name: "Demo doctor", Title: "Dr", City: "Demo city",
  DoctorOrganizationCode: 0, AvailabileForOnLine: true,
};
const choice = {
  providerId: "2_demo",
  currentTime: "2027-06-14T11:15:00+03:00",
  newTime: "2027-03-15T08:45:00+02:00",
};
const old = {
  ServiceId: "demo",
  ServiceType: 2,
  AppointmentType: 0,
  AppointmentDate: "2027-06-14T00:00:00",
  AppointmentDateAndTime: choice.currentTime,
  FromTime: "0001-01-01T11:15:00",
  ToTime: "0001-01-01T11:30:00",
  AvailableActions: [1, 2, 3],
  IsExternalAppointment: false,
  AppointmentTimePassed: false,
  DoctorOrganizationCode: 0,
  ExternalAppointmentId: "synthetic-reference",
};
const newRow = {
  ...old,
  AppointmentDate: "2027-03-15T00:00:00",
  AppointmentDateAndTime: choice.newTime,
  FromTime: "0001-01-01T08:45:00",
  ToTime: "0001-01-01T09:00:00",
};
const calendar = "/umbraco/api/AppointmentApi/VisitsAndAppointments";
const update = "/api/appointment/update";
const cancel = "/api/appointment/delete";
const cancelChoice = { providerId: choice.providerId, currentTime: choice.currentTime };
const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "content-type": "application/json" },
});

async function fixture(options: {
  enabled?: boolean;
  cancellationEnabled?: boolean;
  actions?: readonly number[];
  available?: boolean;
  acceptsUpdate?: boolean;
  memberMatches?: boolean;
  result?: (typeof old)[];
  targetSlot?: { fromTime: string; toTime: string };
  cancellationNotice?: "dermatology" | "referral" | "unknown";
  cancellationSubtype?: string;
  laboratory?: boolean;
} = {}) {
  const service = options.laboratory ? { ServiceId: "000123", ServiceType: 6 } : { ServiceId: "demo", ServiceType: 2 };
  const servicePath = `${service.ServiceType}/${service.ServiceId}/0`;
  let rows = [{ ...old, ...service, AvailableActions: [...(options.actions ?? old.AvailableActions)] }];
  const targetSlot = options.targetSlot ?? { fromTime: choice.newTime, toTime: "2027-03-15T09:00:00+02:00" };
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(input.toString()).pathname;
    if (path === "/api/Personal/User") return json({
      LoginUser: { Id: "demo-member", IdType: 1 },
      CurrentUser: { Id: options.memberMatches === false ? "other-member" : "demo-member", IdType: 1 },
    });
    if (path === calendar) {
      expect(init?.method).toBe("POST");
      return json({ FutureAppointments: rows });
    }
    if (path.endsWith("/RecordIndexSearch")) return json(provider);
    if (path === `/api/appointment/start/${servicePath}/create`) return json({
      session: { id: service.ServiceId, type: service.ServiceType, appointmentType: 0, allowedTypes: [0], prevalidation: null },
      details: { organizationCode: 0, name: "Example lab", fullAddress: "1 Example St, Example City" },
      markers: { restricted: false, requireUserAptSelection: false },
      meta: { billing: null, disclaimer: null, messages: {
        group: options.laboratory ? "" : "<p>בביקור ראשון לרופא/ה יש להצטייד בהפניה מרופא/ה מטפל/ת.</p>",
        aptType: "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: 0",
        subType: "",
      } },
      steps: [{ blocks: ["details.block"] }, { blocks: ["datepicker.block"] }, { blocks: ["summary.block"] }],
    });
    if (path === `/api/appointment/start/${servicePath}/delete`) return json({
      session: { id: service.ServiceId, type: service.ServiceType, appointmentType: 0,
        allowedTypes: options.cancellationNotice === "dermatology" || options.cancellationNotice === "unknown" ? [0, 1] : [0],
        prevalidation: null },
      details: { organizationCode: 0, name: "Example lab", fullAddress: "1 Example St, Example City" },
      markers: { restricted: false, requireUserAptSelection: false },
      meta: { billing: null, disclaimer: null, messages: {
        group: options.cancellationNotice === "dermatology"
          ? "אם מדובר בביקור וידאו או טלפוני שמטרתו התייעצות לגבי שומות – אנחנו ממליצים על ביקור במרפאה."
          : options.cancellationNotice === "referral" ? "<p>בביקור ראשון לרופא/ה יש להצטייד בהפניה מרופא/ה מטפל/ת.</p>"
            : options.cancellationNotice === "unknown" ? "Unsupported cancellation conditions" : "",
        aptType: "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: " +
          (options.cancellationNotice === "dermatology" || options.cancellationNotice === "unknown" ? "0_1" : "0"),
        subType: options.cancellationSubtype === undefined ? "" :
          "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: " + options.cancellationSubtype,
      } },
      steps: [{ blocks: ["cancel.block"] }],
    });
    if (path === `/api/appointment/monthly/${servicePath}`) {
      return json([{ day: "2027-03-15T00:00:00", available: true }]);
    }
    if (path === `/api/appointment/daily/${servicePath}`) {
      return json(options.available === false ? [] : [targetSlot]);
    }
    if (path === update) {
      rows = options.result ?? [{ ...newRow, ...service }];
      if (options.acceptsUpdate === false) throw new Error("synthetic lost response");
      return json({});
    }
    if (path === cancel) {
      rows = options.result ?? [];
      if (options.acceptsUpdate === false) throw new Error("synthetic lost response");
      return json({});
    }
    throw new Error("Unexpected endpoint " + path);
  });
  const client = new MeuhedetAppointmentClient({
    fetch,
    session: { provider: "meuhedet", version: 1, authenticatedAt: "2026-12-07T00:00:00Z", cookies: await new CookieJar().serialize() },
    now: () => Date.parse("2026-12-07T00:00:00Z"),
    allowReschedule: options.enabled,
    allowCancellation: options.cancellationEnabled,
  });
  return { client, fetch, updates: () => fetch.mock.calls.filter(([url]) => new URL(url.toString()).pathname === update),
    cancellations: () => fetch.mock.calls.filter(([url]) => new URL(url.toString()).pathname === cancel) };
}

const laboratoryChoice = { ...choice, providerId: "6_000123" };

it("reads lab calendars using the raw service ID including its leading zeros", async () => {
  const f = await fixture({ laboratory: true });
  await expect(f.client.availability(laboratoryChoice.providerId, "2027-03-15", 0, "month"))
    .resolves.toMatchObject({ days: [{ date: "2027-03-15", available: true }] });
  await expect(f.client.availability(laboratoryChoice.providerId, "2027-03-15", 0, "day"))
    .resolves.toMatchObject({ slots: [{ fromTime: choice.newTime, toTime: "2027-03-15T09:00:00+02:00" }] });
  await expect(f.client.availability(laboratoryChoice.providerId, "2027-03-15", 1, "day"))
    .rejects.toMatchObject({ code: "INVALID_APPOINTMENT_QUERY" });
  expect(f.fetch).toHaveBeenCalledTimes(2);
});

it("prepares and verifies a lab transfer through a single update for the same lab", async () => {
  const f = await fixture({ enabled: true, laboratory: true });
  const prepared = await f.client.prepareReschedule(laboratoryChoice);
  expect(prepared.review).toMatchObject({ ...laboratoryChoice, serviceKind: "laboratory",
    doctor: "Example lab", clinic: "1 Example St, Example City", referralRequiredForFirstVisit: false });
  expect(f.updates()).toHaveLength(0);
  expect(await f.client.submitReschedule(prepared)).toBe("rescheduled");
  expect(f.updates()).toHaveLength(1);
  const [[, init]] = f.updates();
  expect(JSON.parse(init?.body as string)).toMatchObject({
    Old: { PoiId: "000123", PoiType: 6, ExternalProviderId: old.ExternalAppointmentId },
    New: { PoiId: "000123", PoiType: 6, StartTime: choice.newTime },
  });
  expect(f.fetch.mock.calls.some(([url]) => /RecordIndexSearch|\/api\/appointment\/(create|delete)/.test(url.toString()))).toBe(false);
});

it("does not count a doctor appointment as proof of a lab transfer", async () => {
  const f = await fixture({ enabled: true, laboratory: true, result: [{ ...newRow, ServiceId: "000123" }] });
  const prepared = await f.client.prepareReschedule(laboratoryChoice);
  expect(await f.client.submitReschedule(prepared)).toBe("outcome_uncertain");
  expect(f.updates()).toHaveLength(1);
});

it("prepares a transfer from the own account calendar without changing either slot", async () => {
  const f = await fixture();
  const p = await f.client.prepareReschedule(choice);
  expect(p.review).toMatchObject({
    currentTime: choice.currentTime, newTime: choice.newTime,
    referralRequiredForFirstVisit: true,
  });
  expect(JSON.stringify(p.review)).not.toContain(old.ExternalAppointmentId);
  expect(f.updates()).toHaveLength(0);
  await expect(f.client.submitReschedule(p)).rejects.toMatchObject({ code: "RESCHEDULE_DISABLED" });
});

it.each([
  [{ actions: [1, 3] }, "APPOINTMENT_CHANGE_UNAVAILABLE"],
  [{ available: false }, "APPOINTMENT_SLOT_UNAVAILABLE"],
  [{ memberMatches: false }, "ACCOUNT_CONTEXT_MISMATCH"],
] as const)("rejects an ineligible transfer before any write", async (options, code) => {
  const f = await fixture({ ...options, enabled: true });
  await expect(f.client.prepareReschedule(choice)).rejects.toMatchObject({ code });
  expect(f.updates()).toHaveLength(0);
});

it("uses exactly one update containing both slots and verifies the resulting calendar", async () => {
  const f = await fixture({ enabled: true });
  const p = await f.client.prepareReschedule(choice);
  expect(await f.client.submitReschedule(p)).toBe("rescheduled");
  const [[, init]] = f.updates();
  expect(init).toMatchObject({ method: "POST", redirect: "manual" });
  expect(JSON.parse(init?.body as string)).toEqual({
    Old: {
      PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0,
      Date: "2027-06-14T00:00:00+03:00",
      StartTime: "0001-01-01T11:15:00+02:20",
      EndTime: "0001-01-01T11:30:00+02:20",
      ExternalProviderId: "synthetic-reference",
    },
    New: {
      PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0, Platform: null,
      Date: "2027-03-15T00:00:00+02:00", StartTime: choice.newTime, EndTime: "2027-03-15T09:00:00+02:00",
      Email: null, Phone: null, PrefId: null,
    },
  });
  await expect(f.client.submitReschedule(p)).rejects.toMatchObject({ code: "RESCHEDULE_PREPARATION_INVALID" });
  expect(f.updates()).toHaveLength(1);
  expect(f.fetch.mock.calls.some(([url]) => /\/api\/appointment\/(create|delete)/.test(url.toString()))).toBe(false);
});

it("reconciles an uncertain update once and never submits again", async () => {
  const f = await fixture({ enabled: true, acceptsUpdate: false, result: [old] });
  const p = await f.client.prepareReschedule(choice);
  expect(await f.client.submitReschedule(p)).toBe("old_appointment_observed");
  expect(f.updates()).toHaveLength(1);
});

it("prepares and verifies a transfer to a later future slot", async () => {
  const later = "2027-07-14T11:15:00+03:00";
  const f = await fixture({
    enabled: true,
    targetSlot: { fromTime: later, toTime: "2027-07-14T11:30:00+03:00" },
    result: [{ ...old, AppointmentDate: "2027-07-14T00:00:00", AppointmentDateAndTime: later }],
  });
  const p = await f.client.prepareReschedule({ ...choice, newTime: later });
  expect(p.review).toMatchObject({ currentTime: choice.currentTime, newTime: later });
  expect(f.updates()).toHaveLength(0);
  expect(await f.client.submitReschedule(p)).toBe("rescheduled");
  expect(f.updates()).toHaveLength(1);
});

it("rejects a transfer to the same slot or from a past appointment before reading", async () => {
  const f = await fixture();
  await expect(f.client.prepareReschedule({ ...choice, newTime: choice.currentTime }))
    .rejects.toMatchObject({ code: "INVALID_RESCHEDULE_TIMES" });
  await expect(f.client.prepareReschedule({ ...choice, currentTime: "2026-12-01T11:15:00+02:00" }))
    .rejects.toMatchObject({ code: "INVALID_RESCHEDULE_TIMES" });
  expect(f.fetch).not.toHaveBeenCalled();
});

it("prepares an exact cancellation without changing a visit and shares its attempt lock with rescheduling", async () => {
  const f = await fixture();
  const prepared = await f.client.prepareCancellation(cancelChoice);
  expect(prepared.review).toMatchObject(cancelChoice);
  expect(JSON.stringify(prepared.review)).not.toContain(old.ExternalAppointmentId);
  expect(prepared.claimKey).toBe((await f.client.prepareReschedule(choice)).claimKey);
  const slot = [choice.providerId, "2027-06-14", choice.currentTime, "2027-06-14T11:30:00+03:00"];
  expect(prepared.bookingClaimKey).toBe(createHash("sha256").update(JSON.stringify(slot)).digest("hex"));
  await expect(f.client.submitCancellation(prepared)).rejects.toMatchObject({ code: "CANCELLATION_DISABLED" });
  expect(f.cancellations()).toHaveLength(0);
});

it("sends one cancellation request for the exact old visit and verifies its disappearance", async () => {
  const f = await fixture({ cancellationEnabled: true });
  const prepared = await f.client.prepareCancellation(cancelChoice);
  expect(await f.client.submitCancellation(prepared)).toBe("cancelled");
  const [[, init]] = f.cancellations();
  expect(init).toMatchObject({ method: "POST", redirect: "manual" });
  expect(JSON.parse(init?.body as string)).toEqual({ Deleted: {
    PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0, Date: "2027-06-14T00:00:00+03:00",
    StartTime: "0001-01-01T11:15:00+02:20", EndTime: "0001-01-01T11:30:00+02:20",
    ExternalProviderId: "synthetic-reference", Platform: null, Email: null, Phone: null,
  } });
  await expect(f.client.submitCancellation(prepared)).rejects.toMatchObject({ code: "CANCELLATION_PREPARATION_INVALID" });
  expect(f.cancellations()).toHaveLength(1);
  expect(f.updates()).toHaveLength(0);
});

it("does not cancel a visit without Meuhedet's Cancel action", async () => {
  const f = await fixture({ cancellationEnabled: true, actions: [1, 2] });
  await expect(f.client.prepareCancellation(cancelChoice)).rejects.toMatchObject({ code: "APPOINTMENT_CANCELLATION_UNAVAILABLE" });
  expect(f.cancellations()).toHaveLength(0);
});

it("shares the laboratory transfer claim with cancellation and submits one exact cancellation", async () => {
  const f = await fixture({ laboratory: true, cancellationEnabled: true });
  const prepared = await f.client.prepareCancellation({ ...cancelChoice, providerId: laboratoryChoice.providerId });
  expect(prepared.review).toMatchObject({ serviceKind: "laboratory", doctor: "Example lab" });
  expect(prepared.claimKey).toBe((await f.client.prepareReschedule(laboratoryChoice)).claimKey);
  expect(f.cancellations()).toHaveLength(0);
  expect(await f.client.submitCancellation(prepared)).toBe("cancelled");
  expect(f.cancellations()).toHaveLength(1);
  expect(JSON.parse(f.cancellations()[0][1]?.body as string)).toMatchObject({ Deleted: { PoiId: "000123", PoiType: 6 } });
});

it("prepares an in-clinic dermatology cancellation with the observed video notice", async () => {
  const f = await fixture({ cancellationEnabled: true, cancellationNotice: "dermatology" });
  const p = await f.client.prepareCancellation(cancelChoice);
  expect(p.review).toMatchObject(cancelChoice);
  expect(p.body.Deleted.Type).toBe(0);
  expect(f.cancellations()).toHaveLength(0);
});

it("still rejects unknown cancellation conditions for a clinic offering video visits", async () => {
  const f = await fixture({ cancellationEnabled: true, cancellationNotice: "unknown" });
  await expect(f.client.prepareCancellation(cancelChoice)).rejects.toMatchObject({ code: "UNSUPPORTED_APPOINTMENT_FLOW" });
  expect(f.cancellations()).toHaveLength(0);
});

it("prepares cancellation with the portal's first-visit referral reminder", async () => {
  const f = await fixture({ cancellationEnabled: true, cancellationNotice: "referral" });
  const prepared = await f.client.prepareCancellation(cancelChoice);
  expect(prepared.review).toMatchObject(cancelChoice);
  expect(f.cancellations()).toHaveLength(0);
});

it("prepares the observed clinic-only cancellation with subtype title 99 and the referral reminder", async () => {
  const f = await fixture({ cancellationEnabled: true, cancellationNotice: "referral", cancellationSubtype: "99" });
  const prepared = await f.client.prepareCancellation(cancelChoice);
  expect(prepared.review).toMatchObject({ ...cancelChoice, doctor: provider.Name });
  expect(prepared.body.Deleted).toMatchObject({ PoiId: old.ServiceId, Type: 0 });
  expect(f.cancellations()).toHaveLength(0);
});

it.each([
  { cancellationNotice: "referral", cancellationSubtype: "98" },
  { cancellationNotice: "dermatology", cancellationSubtype: "99" },
] as const)("rejects unsupported subtype or format combinations for cancellation (%j)", async options => {
  const f = await fixture({ ...options, cancellationEnabled: true });
  await expect(f.client.prepareCancellation(cancelChoice)).rejects.toMatchObject({ code: "UNSUPPORTED_APPOINTMENT_FLOW" });
  expect(f.cancellations()).toHaveLength(0);
});

it("reconciles a cancellation with a lost response and never retries the write", async () => {
  const f = await fixture({ cancellationEnabled: true, acceptsUpdate: false, result: [old] });
  const prepared = await f.client.prepareCancellation(cancelChoice);
  expect(await f.client.submitCancellation(prepared)).toBe("old_appointment_observed");
  expect(f.cancellations()).toHaveLength(1);
});
