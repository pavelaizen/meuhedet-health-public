# MCP server

## Read-only deployment mode

Run `node dist/cli.js mcp --read-only` for session status, public doctor search, availability, upcoming appointments, lab results, visit referrals, prescription history, and online correspondence. The server does not register any sign-in or booking tools in this mode, even if `MEUHEDET_ENABLE_BOOKING=1`. Sign in separately through the private CLI. Use [the Linux launcher](../deploy/mini/README.md) to keep one process at a time on a session directory.

The read-only catalog returns selected scalar fields and rejects unsupported response shapes. Its appointment tool reads the portal's future appointment list in the login member's context. It returns booked appointments as `Items` and includes the `providerId` when available for doctors (`2_`) and laboratories (`6_`), for checking other slots at the same location. Lab details include basic single-value and scale records from the ordinary test sections. Hidden lab items, clinical notes, special sections and attachments are omitted. The output remains personal health information. Use the official portal when you need a complete record.

`meuhedet_visit_referrals` returns visible referral summaries with dates, doctors, types, and descriptions. It omits hidden rows, patient and document identifiers, and referral PDFs. `meuhedet_prescription_history` returns up to 30 prescription rows with dates, doctors, and medication names. For dosage or prescription documents, use the portal. `meuhedet_doctor_correspondence` reads requests and replies for the logged-in member, with separate `Items` and `Pending` collections. Its optional `limit` is applied per collection. Doctor reply attachments include a name and an opaque `documentRef`. Use `meuhedet_read_doctor_document` for one page at a time. Each read rechecks the member, visible correspondence and file ownership. PDF text is extracted locally with Poppler, included in the mini image. Scans and image attachments are returned as images. Select `view=image` for the original page layout. Standalone installations need `pdfinfo`, `pdftotext` and `pdftocairo` on PATH.

`meuhedet_past_appointments` reads the selected patient's visible appointment history within the portal's two-year search window. Filter by inclusive dates or part of a specialty or doctor's name as shown by Meuhedet (for example, `עיניים` for ophthalmology). Results are newest first. Set `limit: 1` for the latest match. An appointment entry does not confirm attendance.

`meuhedet_visit_summaries` lists visit summaries (סיכומי ביקור) returned by the selected patient’s Medical File. Filter by `fromDate`, `toDate` and part of the doctor’s name. Use `meuhedet_read_visit_summary` with the returned `documentRef` to open one page as text or an image. The server checks the member and matches the document to the current list on each read. A visit in appointment history or a referral alone does not establish that a summary is available.

`meuhedet_institute_results` searches institute results (תוצאות בדיקות מכונים) for the signed-in account owner by an inclusive `fromDate` and `toDate`. The optional `query` matches a substring from the examination description, institute or doctor name. The list shows up to 30 results by default. Narrow the dates or raise `limit` to at most 50. Give `meuhedet_read_institute_report` a returned `documentRef` and the same date range to read a page of an available CT, MRI, echocardiogram or other written report. Use `view: "image"` for the original page layout. Access is limited to documents served by Meuhedet in this section and currently supports the account owner. Raw radiology images and external institute viewers are outside this feature.

`meuhedet_prepare_family_doctor_request` checks the family doctor's current availability for online requests and optionally returns a draft of up to 200 characters, including spaces. Use only letters, digits and spaces. When a recipient is available the tool links to Meuhedet's official form, where the patient selects the recipient, copies the text and submits. When blocked it returns the portal's reason. Preparing a draft sends no message.

Before these reads, the portal's current member must match the login member. Referral and correspondence rows are also filtered against that member's identifier and type. This keeps delegated family access outside the read-only projections.

## In-chat sign-in

In a host that supports MCP Apps, call `meuhedet_sign_in` to display the native sign-in component inside the conversation. The user enters their ID, phone, and SMS code in the component. The app calls `meuhedet_sign_in_action`, which declares `_meta.ui.visibility: ["app"]`; the agent must never call this tool or supply credentials. A random flow capability is returned only in widget metadata, not model-facing content. The component uses no direct network requests, third-party assets, browser cookie exports, or browser storage. After successful authentication, the server saves the ID and phone number in `sign-in-profile.json` alongside the session, using the same owner-only file protection. Neither value is returned to the component or model. On later sign-ins, the user selects “Send SMS code” and enters only the new code. “Use different details” deletes the saved profile and restores the ID/phone form. SMS codes are never persisted; cancelling or failing the first sign-in does not save a profile. Session expiry does not erase the saved profile. This convenience currently applies to native MCP sign-in; browser and terminal sign-in do not save these details. The local MCP server uses the same `MeuhedetAuth` implementation and private session store as the browser sign-in flow.

On the single-account private HTTP tunnel, set `MEUHEDET_HTTP_SIGN_IN=1` and refresh the plugin tools to enable in-chat renewal. For first-time setup in a dedicated private instance accessible only from the intended user's ChatGPT workspace, also set `MEUHEDET_HTTP_SIGN_IN_ALLOW_ENROLLMENT=1`. If the instance has no session or profile, the user enters their ID and phone in the card and confirms the SMS code. The first verified login saves the profile. Later sign-ins use that profile, and the remote card cannot replace or clear it. With enrollment disabled, an existing private profile is required. Each sign-in flow is bound to the originating ChatGPT organization, user and conversation. If session keepalive is enabled, successful renewal starts it again.

A missing or expired session prompts the assistant to open the sign-in card. For an interrupted request, **Connect and continue** resumes after SMS verification. If the chat declines the automatic follow-up, the card offers **Continue my request**. Profile lookup, availability checks and appointment preparations can resume. If sign-in interrupted an appointment confirmation, the continuation checks the patient's calendar and any new change requires fresh confirmation.

If the sign-in card disappeared, ask the assistant to restart Meuhedet sign-in in the intended chat. The assistant passes `restart=true` to `meuhedet_sign_in`. The private ChatGPT connection can replace an unfinished attempt from another chat belonging to the same user and workspace. The new card uses its own SMS code and continuation. Opening the card sends no SMS. If a restart is unavailable, the response reports the remaining time before the old attempt expires.

After sign-in and any requested follow-up, the card asks the chat host to close it. Hosts may retain a compact completion status. On reopen, the card restores completion where supported or checks the sign-in flow before showing the SMS form.

The server must be connected to an MCP Apps host before the component can render. In other hosts, use the local `login --browser` fallback.

Native host rendering remains unverified; protocol tests use synthetic credentials and an in-memory MCP connection. The standalone browser login and dashboard lab read have completed a live authenticated run; this does not establish completeness or validate every API reader.

After Meuhedet verifies a booking, move or cancellation, the card offers a separate action for the user's preferred calendar. Pressing it asks the chat to use a connected calendar or help with a manual change. For a new booking, hosts with file download support also offer a local iCalendar file with the appointment time and clinic. In family mode the file includes the reviewed patient's name in the event description. Importing a file creates a snapshot. Moving or removing a saved event requires access to that calendar or editing it manually.

## Family profiles on the private tunnel

Family profiles are enabled by default on private HTTP instances. Refresh an existing connection's plugin tools after upgrading to this configuration. Set `MEUHEDET_HTTP_FAMILY_PROFILES=0` to keep an instance owner-only. The option requires verified workspace, user and conversation metadata supplied by the tunnel. Each instance still uses one Meuhedet login and its private state directory.

Use `meuhedet_list_profiles` to resolve a named patient. The connector lists the owner and the family profiles returned to that login by Meuhedet. For one request pass the profile's `profileRef` to the personal tool, and for an explicit switch use `meuhedet_select_profile`. Each chat starts with the owner and keeps its saved selection across server restarts. A withdrawn or unrecognized selection returns an error and requires an explicit choice.

Medical results identify the patient. Lab details require the `labRef` from that patient's lab list. Cancellation and rescheduling require the `appointmentRef` from their future appointments. These references are private to the chat and issued by the running server, so refresh the lists after a server restart. Appointment and cardless-visit proposals require an explicit `profileRef`. Confirmation shows the patient's name. A changed selection, a new login, a revoked delegation or an expired proposal requires a new card.

The connector checks the logged-in owner and the selected patient against the portal. The patient's selection cookie is scoped to the operation and is excluded from the saved login session. An interrupted read or preparation can return a `resumeId` linked to its parameters and chat. Pass it to the sign-in card with `resumeRequest=true`. If the ID is omitted, the server only resumes when there is one matching continuation in the same chat. If the patient could not be verified, the continuation starts with profile lookup.

## Hosting the cards in another chat client

The cards use the MCP Apps host's light or dark theme and style variables when supplied. For a conversation in English, Russian, or Hebrew, pass `language: "en"`, `"ru"`, or `"he"` to a card's launch tool. If omitted, the card uses the host's locale when available. The SMS field offers the mobile keyboard's one-time-code suggestion when supported.

The independent `@meuhedet/cards` workspace contains the appointment and SMS views. The built package exposes them at `meuhedet-health/cards`. They can run with a browser adapter supplied by another client. The views receive plain appointment and sign-in data, display the form, and forward the user's actions to that adapter.

Import `renderAppointmentCard(action, hostScript)` or `renderSignInCard(hostScript)`. Supply trusted application code defining `connectAppointmentCard` or `connectSignInCard` according to the exported TypeScript contracts. Deliver the initial data during `start`. Handle confirmations and SMS through a private, authenticated backend. Keep capability tokens and credentials out of conversation messages. A host can omit widget-state persistence by returning `undefined` from `savedState` and using a no-op `saveState`. Advertise file download support only when the host implements it.

For MCP Apps, `packages/mcp/src/appointment-card.ts` and `sign-in-component.ts` supply these adapters, translate tool results, and invoke the registered app-only tools. The shared protocol bridge is in `card-host.ts`. ChatGPT-specific compatibility lives in `chatgpt-host.ts`. The server owns the session, validates approvals, and executes operations.

An embedding that uses the HTTP handler can import `createMeuhedetHttpMcp` from `meuhedet-health/mcp` and supply `approvalScope`. Derive this opaque scope from the authenticated host, user and conversation on every request. Return `undefined` if that binding is unavailable. The existing ChatGPT tunnel uses its own scope resolver by default. The host must support MCP Apps to render the buttons and private SMS form, including app-only tool calls. Calendar downloads depend on the host's advertised file-download capability. Without widget state support a live card can display the outcome, but reopening the card may lose its displayed status.

## Setup

Build the project from a local checkout, have the agent initiate local browser sign-in, then configure your MCP client to launch the built file:

```sh
npm install
npm run build
node dist/cli.js login --browser
node dist/cli.js mcp
```

Example MCP configuration (replace the path with the absolute path to your checkout):

```json
{
  "mcpServers": {
    "meuhedet-health": {
      "command": "node",
      "args": ["/absolute/path/to/meuhedet-health/dist/cli.js", "mcp"]
    }
  }
}
```

The stdio server uses the CLI's local session file and requires no network listener. The existing account readers include `meuhedet_session_status`, `meuhedet_lab_stickers`, `meuhedet_lab_results`, `meuhedet_lab_result`, `meuhedet_prescriptions`, `meuhedet_active_medicines`, `meuhedet_medicine_approvals`, `meuhedet_purchased_medicines`, `meuhedet_prescription_history`, `meuhedet_future_appointments`, `meuhedet_visit_approvals`, and `meuhedet_visit_referrals`.

The private HTTP mode uses an owner-only Unix socket on the mini PC. It uses the same session store and supports separately enabled booking, rescheduling, and cancellation through a compatible chat host. See the [appointment workflow](APPOINTMENTS.md) for setup and confirmation requirements.

`meuhedet_lab_results` requires `{ "fromDate": "YYYY-MM-DD", "toDate": "YYYY-MM-DD" }`, a valid date window with `fromDate` no later than `toDate`; backend boundary inclusion is unverified. `meuhedet_lab_result` requires `{ "labCode": "CODE", "stickerId": "ID", "date": "YYYYMMDD" }`; both identifiers must be numeric strings and the detail date should come from a sticker listing. These inputs are strictly validated, with no arbitrary path or URL argument. Results pass through the clinical privacy filter and a 128 KiB output cap. Reads are serialized so a refreshed session is saved before the next read.

The reads use public-frontend-derived endpoint paths. Authenticated response behavior and completeness are unverified. Empty results do not prove absence of records. Review [privacy and authentication notes](AUTH.md) before sharing results with an assistant.

## Doctor search and guarded booking

The server additionally exposes `meuhedet_search_doctors`, `meuhedet_appointment_availability`, `meuhedet_prepare_appointment`, `meuhedet_execute_appointment` and `meuhedet_booking_status`. Search requires no session. Availability/preparation are read-only; execution is the only mutating tool and has explicit mutation annotations.

Legacy stdio booking is disabled unless `MEUHEDET_ENABLE_BOOKING=1` is deliberately configured. A compatible host must present form elicitation through protocol 2026-07-28 or the SDK legacy adapter and return human approval of the exact proposal. Unsupported hosts fail closed. Local exclusive attempt markers prevent automatic replay across restarts, and response uncertainty never triggers a retry. See the [appointment workflow](APPOINTMENTS.md) for schemas, states, limitations, and private validation steps.
