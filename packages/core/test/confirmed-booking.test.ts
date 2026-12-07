import { expect, it, vi } from "vitest";
import { CookieJar } from "tough-cookie";
import { MeuhedetAppointmentClient } from "../src/appointments";

const choice = {
  providerId: "2_demo", date: "2027-06-21", fromTime: "2027-06-21T10:10:00+03:00", toTime: "2027-06-21T10:20:00+03:00",
};
const route = "/api/appointment/create";
const visit = { ServiceId: "demo", ServiceType: 2, AppointmentType: 0, AppointmentDateAndTime: choice.fromTime };
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });

async function setup(options: { enabled?: boolean; alreadyBooked?: boolean; blocked?: boolean; lostResponse?: boolean; lab?: boolean } = {}) {
  const service = options.lab ? { ServiceId: "000123", ServiceType: 6 } : { ServiceId: "demo", ServiceType: 2 };
  const servicePath = `${service.ServiceType}/${service.ServiceId}/0`;
  const bookedVisit = { ...visit, ...service };
  let rows = options.alreadyBooked ? [bookedVisit] : [];
  const fetch = vi.fn(async (url: string | URL | Request, request?: RequestInit) => {
    const path = new URL(url.toString()).pathname;
    switch (path) {
      case "/api/Personal/User":
        return json({ LoginUser: { Id: "demo", IdType: 1 }, CurrentUser: { Id: "demo", IdType: 1 } });
      case "/umbraco/api/AppointmentApi/VisitsAndAppointments":
        return json({ FutureAppointments: rows });
      case "/umbraco/api/IndexSearchApi/RecordIndexSearch":
        return json({ Id: "2_demo", Type: 2, Name: "Demo doctor", Title: "Dr", Specialization: "Dermatology",
          City: "Demo city", DoctorOrganizationCode: 0, AvailabileForOnLine: true });
      case `/api/appointment/start/${servicePath}/create`:
        return json({
          session: { id: service.ServiceId, type: service.ServiceType, appointmentType: 0, allowedTypes: options.lab ? [0] : [0, 1], prevalidation: null },
          details: { organizationCode: 0, name: "Example laboratory", fullAddress: "Example street 1" },
          markers: { restricted: false, requireUserAptSelection: false },
          meta: { billing: options.blocked ? { required: true } : null, disclaimer: null, messages: {
            group: options.lab ? null : "<p>אם מדובר בביקור וידאו או טלפוני שמטרתו התייעצות לגבי שומות – אנחנו ממליצים על ביקור במרפאה.</p>",
            aptType: "CreateAppointment 2022 :: AppointmentWizard :: AppointmentSwicher :: Title :: " + (options.lab ? "0" : "0_1"),
            subType: "",
          } },
          steps: [{ blocks: ["details.block"] }, { blocks: ["datepicker.block"] }, { blocks: ["summary.block"] }],
        });
      case `/api/appointment/daily/${servicePath}`:
        return json([{ fromTime: choice.fromTime, toTime: choice.toTime }]);
      case route:
        expect(request?.method).toBe("POST");
        if (options.lostResponse) throw new Error("timeout on synthetic request");
        rows = [bookedVisit];
        return json({});
      default:
        throw new Error("Unexpected endpoint " + path);
    }
  });
  const client = new MeuhedetAppointmentClient({ fetch, allowBooking: options.enabled,
    session: { provider: "meuhedet", version: 1, authenticatedAt: "2026-12-07T00:00:00Z", cookies: await new CookieJar().serialize() },
    now: () => Date.parse("2026-12-07T00:00:00Z"),
  });
  return { client, posts: () => fetch.mock.calls.filter(([url]) => new URL(url.toString()).pathname === route) };
}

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
