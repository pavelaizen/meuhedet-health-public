# Doctor search and appointment workflow

## Availability and validation

`MeuhedetDirectory.searchDoctors({query, city?, page?, limit?})` searches the public professional directory. The implementation fetches the site's published configuration, uses its read-only Algolia configuration in memory, and returns only doctor/location fields. Portal cookies never reach Algolia. The API key is neither hard-coded nor returned. Only an app-ID-derived Algolia host is allowed; redirects are refused. City is an exact filter, not a distance radius.

`MeuhedetAppointmentClient.availability(providerId, date, appointmentType, scope)` reads monthly dates or daily slots. Modern types are 0 clinic, 1 video and 2 phone. They differ from some legacy wizard values. Use the `2_` doctor ID from doctor search or future appointments. For a laboratory, use the `6_` ID from future appointments and appointment type 0. The timezone is Asia/Jerusalem. Invalid dates and unknown response structures return errors.

Public doctor search, appointment-focused private sign-in, and authenticated monthly/daily availability were exercised live on 2026-10-14. Public directory results alone never prove available slots or clinical suitability. A later authenticated read returned HTTP 401 and stopped without initiating another SMS. Null contact fields, live preparation and booking remain unverified. All mutation tests use synthetic responses; no real appointment has been created, changed or cancelled.

Preparation accepts the observed ordinary clinic block sequence `details.block`, `datepicker.block`, `summary.block`. Explicit null prevalidation means no alert, matching the official frontend; a non-null result must be affirmative, unblocked and message-free. A missing or unknown prevalidation value fails closed. Restricted visits, required/unknown billing, nonempty or unknown message categories, disclaimers, extra/reordered/duplicate blocks and external providers also stop before slot revalidation. This adapter is tested with synthetic values reflecting the observed shape; it has not been live-validated as a complete proposal flow.

## MCP tools

| Tool | Inputs | Effect |
|---|---|---|
| `meuhedet_search_doctors` | `query`, optional `city`, `page` and `limit` | Public search, without an account session |
| `meuhedet_appointment_availability` | `providerId`, `date`, `scope`, optional `appointmentType` | Authenticated read of dates or slots |
| `meuhedet_prepare_appointment` | `providerId`, `date`, exact returned `fromTime`, `toTime` | Read/revalidate and create an in-memory proposal; no reservation |
| `meuhedet_execute_appointment` | `proposalId` only | Host confirmation followed by at most one create request |
| `meuhedet_booking_status` | `bookingKey` | Read a local attempt marker; does not verify an appointment |

The existing `meuhedet_future_appointments` remains the account reader. The CLI has no booking command. The optional transfer mode below uses the calendar's update action.

## Transfer an existing visit

`mcp --reschedule-preview` adds a read-only transfer check to the read-only catalog. It returns the exact appointment and target for review without an execution proposal. `mcp --reschedule` adds execution for a compatible approval host. Both modes omit sign-in, creation and cancellation tools.

| Tool | Inputs | Effect |
|---|---|---|
| `meuhedet_prepare_reschedule` | `providerId`, `currentTime`, `newTime` as exact Israel timestamps | Checks another future slot for the same clinic and the Change action on the existing appointment. Returns a five-minute proposal. |
| `meuhedet_execute_reschedule` | `proposalId` only | Requests exact human approval through MCP form elicitation, revalidates, then attempts one calendar update. |

The adapter reads the logged-in member's full calendar from `AppointmentApi/VisitsAndAppointments`. It accepts in-person doctor and laboratory visits with an exact provider, date and time, a Change action, and an ordinary clinic wizard. A laboratory transfer keeps the same laboratory and includes its name and address in the confirmation. The review includes the observed first-visit referral notice when applicable. Billing, other notices, external appointments, changed account or slot, and unsupported wizard steps stop the workflow.

After approval the server claims the old appointment in the private attempt journal. It sends the old and new details in one `POST /api/appointment/update`. The result is `rescheduled` only when a subsequent calendar read sees the exact new visit and the old visit is absent. If the old visit is still present, the result reports that observation. A timeout, inconsistent calendar, or unverifiable result blocks automatic retry.

To switch doctors, first prepare and confirm the new booking. If Meuhedet offers to replace a conflicting visit and the private instance allows booking and rescheduling, a separate card or form shows both doctors and times. A second confirmation sends one update with both visits. The server reports success after the calendar shows the new visit and the original is absent. If the new visit is booked independently, offer a separate confirmation to cancel the old visit only after verifying the new booking in the calendar.

The ChatGPT Dot connection over the Secure MCP Tunnel's stdio route did not advertise form elicitation. The private HTTP route negotiates MCP 2026-07-28 and supports the in-chat form. An isolated Dot test exercised its initial action approval, the MCP form response, and the verified synthetic move.

The mini-PC launcher `deploy/mini/run-larisa-tunnel` serves HTTP MCP on an owner-only Unix socket. Configure Secure MCP Tunnel to forward only `http://localhost/mcp` over `/run/tunnel/meuhedet-mcp.sock` and keep the existing personal workspace association. The HTTP runtime runs the preview catalog unless a write operation is explicitly enabled with `MEUHEDET_HTTP_BOOKING=1`, `MEUHEDET_HTTP_RESCHEDULE=1` or `MEUHEDET_HTTP_CANCELLATION=1`. Changes require the same ChatGPT organization, user and conversation on preparation and confirmation. The server checks the signed request state and one-use nonce across requests. The ChatGPT plugin should ask before writes. Clinic records and credentials are excluded from transport logs.

`MEUHEDET_HTTP_APPOINTMENT_CARDS=1` enables in-chat cards for each enabled operation when the client does not advertise form elicitation. New bookings and cancellations also prefer the card when the client advertises support for its MCP Apps MIME type. `MEUHEDET_HTTP_RESCHEDULE_CARD=1` enables the card for transfers alone. Each card shows the provider, clinic and applicable slots, then sends confirmation through an app-only tool after a button press. Its one-use token is returned only in widget metadata, expires with the proposal, and is checked in the same organization, user and conversation. Both approval paths use the same calendar revalidation and attempt journal. The host must support MCP Apps and permit the write action.

With [family profiles](MCP.md#family-profiles-on-the-private-tunnel) enabled, prepare each appointment change with the exact patient's `profileRef`. For cancellation and rescheduling, also use the `appointmentRef` issued with that patient's upcoming appointment. A change to the chat's selected profile invalidates previously prepared cards. The connector reconciles the operation against the reviewed patient's Meuhedet appointments.

For card confirmations, the proposal details are sent to the card. The card displays the verified result after the operation and retains its last displayed status in ChatGPT where widget state is supported. The message below the card points to its current status. The calendar remains the source of truth for current appointments.

When the server selects form confirmation, the preparation result tells the assistant to open the form in the chat. If the card receives a rejected or incomplete preparation, it displays the status without a confirmation button.

## Cancel an existing visit

`meuhedet_prepare_cancellation` checks one in-person doctor or laboratory visit by `providerId` and exact `currentTime` in Israel time. It requires the Cancel action in the member's full calendar and the ordinary cancellation wizard. It accepts the observed clinic-only doctor form with subtype title `99` and no required format selection. The observed informational clinic-visit recommendation for dermatology also permits cancellation of an in-person visit. The in-chat confirmation shows the provider, clinic and exact time.

After approval, the server rechecks the same visit, then submits one `POST /api/appointment/delete`. Cancellation and transfer share the attempt claim for the old visit. The operation reports `cancelled` only when the authenticated calendar no longer shows the exact visit. An uncertain write or a remaining visit blocks automatic retry. Outside providers, passed appointments and unsupported wizard steps stop before the cancellation request.

If the journal confirms a cancellation followed by a verified new booking through this connector for the same slot, the server can prepare a fresh cancellation for the new booking. The user confirms again, and the journal allows one attempt for that rebooking.

## Create a visit from the ChatGPT plugin

The enabled HTTP catalog exposes `meuhedet_prepare_appointment` and `meuhedet_execute_appointment`. Use `meuhedet_search_doctors` or `meuhedet_search_laboratories` to get a provider ID and check availability. Preparation verifies the selected patient, provider, exact Israel time and current availability. The proposal names the provider and clinic, with a specialty and known notices when applicable. Required billing, unexpected wizard conditions and an existing appointment for the same provider stop the attempt.

Doctor booking supports ordinary clinic forms and recognized format selectors that include an in-person visit. It also accepts the observed clinic-only form with subtype title `99` when the portal requires no format selection and provides the ordinary clinic block sequence. The confirmation still includes the known first-visit referral notice when present. An unfamiliar subtype or extra form step stops preparation.

Execution requires the matching in-chat approval. The server rechecks the exact proposal, claims the slot, and sends one create request using the service identifier from the clinic wizard. It reports `booked` only after a successful authenticated calendar read shows one exact new visit.

When a new doctor booking conflicts with an existing appointment, a replacement card is available if replacement is enabled and the conflict matches an eligible visit in the authenticated calendar. The card shows both visits and requires separate approval before sending the portal's combined update. The server checks the calendar for both visits afterward. After a confirmed replacement, the card offers to update the existing event in the user's chosen calendar.

A saved `existing_appointment` result can outlive its original card. When `retryAvailable` is true and the user wants to try the exact doctor slot again, call `meuhedet_prepare_appointment` with `retryConflict: true`. This issues a fresh booking card and makes no booking request. Approval on that card allows one new create request under a separate durable claim. Approval to replace an existing visit still requires the separate replacement card.

## Human approval and duplicate prevention

Execution is off by default. An operator must deliberately set `MEUHEDET_ENABLE_BOOKING=1` only after reviewing and privately validating the authenticated contracts. A development or read-only request never authorizes this change or a real booking.

Execution requires an MCP host supporting form elicitation. The current standalone stdio server is tested through the SDK legacy adapter, which obtains real host elicitation responses before re-entry. Native rendering in the user's host remains unverified. The server returns an exact doctor/location/date/time confirmation through the protocol; it does not accept a `confirmed` argument. The approval envelope uses a per-process HMAC key, a five-minute lifetime, method/transport binding, a proposal ID and a single-use nonce. It is verified before the handler sees it. A new process invalidates old proposals and approval envelopes.

After approval, the server rechecks the login marker, provider/conditions and returned slot. A changed proposal, expiry, cancellation or unsupported questionnaire/disclaimer stops before submission. The initial supported scope is a basic in-person visit with a Meuhedet doctor; other flows are rejected. The initial approval does not send reminders, calendar messages or contact updates, and does not approve replacement of an existing visit.

Before sending a create request, an exclusive `wx` file claim is written and synced under the owner-only `~/.config/meuhedet-health/booking-attempts/` directory (or configured config directory). Only a hash of provider/date/time and an outcome state are persisted. The claim blocks duplicate attempts across processes and restarts; even a crash before POST remains blocked conservatively. The marker is not a backend idempotency key and does not prove exactly-once delivery at Meuhedet.

The create request uses manual redirect handling and is never automatically retried. Timeout, network failure, unexpected content, redirects or an unreadable/torn journal yield uncertainty and block replay. `submitted_unverified` reports an accepted request, requiring a future-appointment check before claiming booking. `existing_appointment` identifies a conflict. The HTTP card flow can prepare the single user-approved retry described above without removing the original marker. Other recorded states remain blocked.

## Source-derived contracts

The contemporary first-party bundle also contains an older `AppointmentApi/CreateAppointment` wrapper. This implementation uses the modern `/api/appointment/` wizard instead. See [research provenance](research/MEUHEDET_APPOINTMENTS.md) for the exact public source and observed field mappings. These are unofficial frontend contracts, not a supported public API.
