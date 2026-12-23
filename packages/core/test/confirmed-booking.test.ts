import { expect, it, vi } from "vitest";
import { CookieJar } from "tough-cookie";
import { MeuhedetAppointmentClient } from "../src/appointments";

const choice = {
  providerId: "2_demo", date: "2027-06-21", fromTime: "2027-06-21T10:10:00+03:00", toTime: "2027-06-21T10:20:00+03:00",
};
const route = "/api/appointment/create";
const update = "/api/appointment/update";
const appointmentTitle = "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: ";
const referralNotice = "<p>בביקור ראשון לרופא/ה יש להצטייד בהפניה מרופא/ה מטפל/ת.</p>";
const visit = { ServiceId: "demo", ServiceType: 2, AppointmentType: 0, AppointmentDateAndTime: choice.fromTime };
const oldVisit = {
  ...visit, ServiceId: "original", AppointmentDateAndTime: "2027-06-22T10:10:00+03:00", AppointmentDate: "2027-06-22T00:00:00",
  FromTime: "0001-01-01T10:10:00", ToTime: "0001-01-01T10:20:00", AvailableActions: [2, 3],
  IsExternalAppointment: false, AppointmentTimePassed: false, DoctorOrganizationCode: 0,
};
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });

async function setup(options: { enabled?: boolean; alreadyBooked?: boolean; blocked?: boolean; lostResponse?: boolean; lab?: boolean;
  formatChoices?: readonly number[]; conflict?: "verified" | "different-time"; clinicOnly?: boolean;
  subtypeTitle?: string; extraBlock?: string } = {}) {
  const service = options.lab ? { ServiceId: "000123", ServiceType: 6 } : { ServiceId: "demo", ServiceType: 2 };
  const servicePath = `${service.ServiceType}/${service.ServiceId}/0`;
  const bookedVisit = { ...visit, ...service };
  const allowedTypes = options.formatChoices ?? (options.lab || options.clinicOnly ? [0] : [0, 1]);
  let rows = options.alreadyBooked ? [bookedVisit] : options.conflict ? [oldVisit] : [];
  const fetch = vi.fn(async (url: string | URL | Request, request?: RequestInit) => {
    const path = new URL(url.toString()).pathname;
    switch (path) {
      case "/api/Personal/User":
        return json({ LoginUser: { Id: "demo", IdType: 1 }, CurrentUser: { Id: "demo", IdType: 1 } });
      case "/umbraco/api/AppointmentApi/VisitsAndAppointments":
        return json({ FutureAppointments: rows });
      case "/umbraco/api/IndexSearchApi/RecordIndexSearch":
        if (new URL(url.toString()).searchParams.get("id") === "2_original")
          return json({ Id: "2_original", Type: 2, Name: "Original physician", City: "Original city", DoctorOrganizationCode: 0 });
        return json({ Id: "2_demo", Type: 2, Name: "Demo doctor", Title: "Dr", Specialization: "Dermatology",
          City: "Demo city", DoctorOrganizationCode: 0, AvailabileForOnLine: true });
      case `/api/appointment/start/${servicePath}/create`:
        return json({
          session: { id: service.ServiceId, type: service.ServiceType, appointmentType: 0, allowedTypes, prevalidation: null },
          details: { organizationCode: 0, name: "Example laboratory", fullAddress: "Example street 1" },
          markers: { restricted: false, requireUserAptSelection: options.formatChoices !== undefined },
          meta: { billing: options.blocked ? { required: true } : null, disclaimer: null, messages: {
            group: options.clinicOnly ? referralNotice : options.lab || options.formatChoices ? null :
              "<p>אם מדובר בביקור וידאו או טלפוני שמטרתו התייעצות לגבי שומות – אנחנו ממליצים על ביקור במרפאה.</p>",
            aptType: appointmentTitle + allowedTypes.join("_"),
            subType: options.subtypeTitle === undefined ? "" : appointmentTitle + options.subtypeTitle,
          } },
          steps: [{ blocks: ["details.block"] }, { blocks: ["datepicker.block"] },
            { blocks: options.extraBlock ? [options.extraBlock, "summary.block"] : ["summary.block"] }],
        });
      case `/api/appointment/daily/${servicePath}`:
        return json([{ fromTime: choice.fromTime, toTime: choice.toTime }]);
      case route:
        expect(request?.method).toBe("POST");
        if (options.lostResponse) throw new Error("timeout on synthetic request");
        if (options.conflict) return json({ existingAppointment: { poiId: "original", poiType: 2, appointmentType: 0,
          appointmentDate: "2027-06-22T00:00:00", startTime: "10:10",
          endTime: options.conflict === "verified" ? "10:20" : "10:25" } });
        rows = [bookedVisit];
        return json({});
      case update:
        expect(request?.method).toBe("POST");
        rows = [bookedVisit];
        return json({});
      default:
        throw new Error("Unexpected endpoint " + path);
    }
  });
  const client = new MeuhedetAppointmentClient({ fetch, allowBooking: options.enabled, allowReschedule: !!options.conflict,
    session: { provider: "meuhedet", version: 1, authenticatedAt: "2026-12-07T00:00:00Z", cookies: await new CookieJar().serialize() },
    now: () => Date.parse("2026-12-07T00:00:00Z"),
  });
  return { client, posts: () => fetch.mock.calls.filter(([url]) => new URL(url.toString()).pathname === route),
    updates: () => fetch.mock.calls.filter(([url]) => new URL(url.toString()).pathname === update) };
}

it("prepares a portal-reported cross-doctor replacement and updates only after second approval", async () => {
  const f = await setup({ enabled: true, conflict: "verified" });
  const result = await f.client.submitBooking(await f.client.prepareBooking(choice));
  if (typeof result === "string") throw new Error(result);
  expect(result.replacement.review).toMatchObject({ oldDoctor: "Original physician", doctor: "Demo doctor",
    currentTime: oldVisit.AppointmentDateAndTime, fromTime: choice.fromTime });
  expect(result.replacement.body.Old).toMatchObject({ PoiId: "original", ExternalProviderId: "",
    StartTime: oldVisit.AppointmentDateAndTime, EndTime: "2027-06-22T10:20:00+03:00" });
  expect(f.updates()).toHaveLength(0);
  const replacement = await f.client.prepareReplacement(result.replacement.choice);
  expect(await f.client.submitReplacement(replacement)).toBe("rescheduled");
  expect(f.posts()).toHaveLength(1);
  expect(f.updates()).toHaveLength(1);
});

it("does not offer replacement when the portal conflict does not match the original calendar times", async () => {
  const f = await setup({ enabled: true, conflict: "different-time" });
  expect(await f.client.submitBooking(await f.client.prepareBooking(choice))).toBe("existing_appointment");
  expect(f.updates()).toHaveLength(0);
});

it("prepares the exact live-shaped clinic booking without holding the slot", async () => {
  const f = await setup();
  const p = await f.client.prepareBooking(choice);
  expect(p.review).toMatchObject({
    doctor: "Demo doctor", clinic: "Demo city", specialization: "Dermatology",
    fromTime: choice.fromTime, toTime: choice.toTime, preferClinicForMoles: true,
  });
  expect(f.posts()).toHaveLength(0);
  await expect(f.client.submitBooking(p)).rejects.toMatchObject({ code: "BOOKING_DISABLED" });
  expect(f.posts()).toHaveLength(0);
});

it("creates the exact appointment once and verifies it in the full calendar", async () => {
  const f = await setup({ enabled: true });
  const p = await f.client.prepareBooking(choice);
  expect(await f.client.submitBooking(p)).toBe("booked");
  const [[url, init]] = f.posts();
  expect(new URL(url.toString()).searchParams.get("session")).toBe("undefined");
  expect(JSON.parse(init?.body as string)).toEqual({ New: {
    PoiId: "demo", PoiType: 2, Type: 0, DoctorOrganizationCode: 0, Platform: null,
    Date: "2027-06-21T00:00:00+03:00", StartTime: choice.fromTime, EndTime: choice.toTime,
    Email: null, Phone: null, PrefId: null,
  } });
  await expect(f.client.submitBooking(p)).rejects.toMatchObject({ code: "BOOKING_PREPARATION_INVALID" });
  expect(f.posts()).toHaveLength(1);
});

it.each([{ formatChoices: [0, 1] }, { formatChoices: [0, 2] }, { formatChoices: [0, 1, 2] }])(
  "prepares only an in-person slot when the portal requires choosing a format ($formatChoices)", async options => {
  const f = await setup(options);
  const prepared = await f.client.prepareBooking(choice);
  expect(prepared.review).toMatchObject(choice);
  expect(prepared.body.New).toMatchObject({ Type: 0, StartTime: choice.fromTime, EndTime: choice.toTime });
  expect(f.posts()).toHaveLength(0);
});

it("prepares an in-person doctor visit with the observed subtype title and shows the referral notice", async () => {
  const f = await setup({ enabled: true, clinicOnly: true, subtypeTitle: "99" });
  const prepared = await f.client.prepareBooking(choice);
  expect(prepared.review).toMatchObject({ ...choice, referralRequiredForFirstVisit: true });
  expect(prepared.body.New).toMatchObject({ Type: 0, StartTime: choice.fromTime, EndTime: choice.toTime });
  expect(f.posts()).toHaveLength(0);
});

it("books a laboratory visit once using its own provider type and verifies the result", async () => {
  const f = await setup({ enabled: true, lab: true });
  const p = await f.client.prepareBooking({ ...choice, providerId: "6_000123" });
  expect(p.review).toMatchObject({ serviceKind: "laboratory", doctor: "Example laboratory", clinic: "Example street 1" });
  expect(f.posts()).toHaveLength(0);
  expect(await f.client.submitBooking(p)).toBe("booked");
  expect(f.posts()).toHaveLength(1);
  expect(JSON.parse(f.posts()[0][1]?.body as string)).toMatchObject({ New: { PoiId: "000123", PoiType: 6 } });
});

it.each([
  [{ alreadyBooked: true }, "APPOINTMENT_ALREADY_PRESENT"],
  [{ blocked: true }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ blocked: true, formatChoices: [0, 2] }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ formatChoices: [1, 2] }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ clinicOnly: true, subtypeTitle: "98" }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ formatChoices: [0, 1], subtypeTitle: "99" }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ formatChoices: [0], subtypeTitle: "99" }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ clinicOnly: true, subtypeTitle: "99", blocked: true }, "UNSUPPORTED_APPOINTMENT_FLOW"],
  [{ clinicOnly: true, subtypeTitle: "99", extraBlock: "additional.block" }, "UNSUPPORTED_APPOINTMENT_FLOW"],
] as const)("stops before any booking if current account or wizard conditions don't allow it", async (options, code) => {
  const f = await setup({ ...options, enabled: true });
  await expect(f.client.prepareBooking(choice)).rejects.toMatchObject({ code });
  expect(f.posts()).toHaveLength(0);
});

it("does not retry a create when the response is lost and the new visit cannot be verified", async () => {
  const f = await setup({ enabled: true, lostResponse: true });
  const p = await f.client.prepareBooking(choice);
  expect(await f.client.submitBooking(p)).toBe("outcome_uncertain");
  expect(f.posts()).toHaveLength(1);
});
