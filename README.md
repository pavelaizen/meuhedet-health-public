# Meuhedet Health

Connect a compatible chat client such as ChatGPT to your own Meuhedet (מאוחדת) account. Look up lab results, find your latest appointment with a specialist, open visit summaries, or review an appointment change before confirming it. The project includes a Model Context Protocol (MCP) server, a CLI, and a TypeScript client. It is independently maintained and uses the same services as the Meuhedet portal. Portal changes can affect availability.

## What you can do

| Task | How it works |
| --- | --- |
| Find a doctor or laboratory | Search the public directory by doctor name, specialty, laboratory or service. An optional exact-city filter narrows results. Directory search works before sign-in. |
| Check appointments and openings | Read upcoming appointments. Use a provider from the directory or an existing booking to see available dates for a month or exact slots for a day. Doctor availability can include clinic, video and phone visits. Laboratory slots are in person. Times use the Israel time zone (`Asia/Jerusalem`). |
| Visit without the physical Meuhedet card | In a compatible MCP Apps host with in-chat sign-in enabled, open the private card and press its button to request the four-digit code for the reviewed patient. The code appears in the card and is valid until midnight in Israel. [Meuhedet help](https://www.meuhedet.co.il/שאלות-ותשובות/) |
| Choose a family profile | On a private HTTP connector, request an authorized family member by name for a single lookup or select their profile for the conversation. Appointment and visit-code confirmations show the selected patient. [Family profile setup](docs/MCP.md#family-profiles-on-the-private-tunnel) |
| Find a past appointment | Search the portal's two-year appointment history by doctor, specialty or inclusive dates. Results show the newest visible entries first, with date, time, provider and clinic where available. For the latest ophthalmology entry, use `specialty: "עיניים"` and `limit: 1`. History entries show what the portal recorded as appointments. |
| Book, move or cancel | The configured private HTTP connector supports ordinary in-person doctor **and laboratory** visits. Review the patient, provider, clinic and exact time. A move keeps the same doctor or laboratory. If Meuhedet offers a replacement with a different doctor, review both visits and confirm the replacement separately. |
| Read lab results | View the dashboard summary, list tests within a date range, then open a result using the identifiers and date from that list. Family mode also verifies the patient-bound lab reference. Results can include numerical values, units, reference ranges and qualitative findings where available. |
| Read prescriptions and referrals | Read prescription history and visit referrals. The local default server also offers the dashboard prescription summary, active and purchased medicines, medicine approvals and visit approvals. The private HTTP and read-only catalogs return referral summaries and up to 30 prescription rows. |
| Open a visit summary (סיכום ביקור) | Find summaries in the selected patient's Medical File by doctor or date range. Open a listed summary using its document reference and read one page at a time as text or an image. Availability depends on what the portal publishes for that visit. |
| Read a doctor's reply and attachments | View the selected patient's supported open and closed online requests, text, replies and status. Open a reply attachment by its document reference. PDFs can be read one page at a time as text or rendered images. Scans, JPEGs and PNGs can be viewed as images. PDF processing runs locally with Poppler, included in the deployment image. |
| Prepare a message for the family doctor | Check whether the doctor is accepting online requests and optionally prepare a draft of up to **200 characters**, including spaces. Use letters, digits and spaces. When available, open the official form, choose the recipient and submit the draft there. If Meuhedet blocks the request, the tool returns the portal's reason. |

### Appointment confirmation and calendars

1. **Find an appointment or slot.** Ask, for example, “Is there an earlier opening with the same doctor at the same clinic?” A search or prepared proposal leaves the booking as it is.
2. **Review and confirm.** The private connector uses a host approval form or, when configured, an in-chat card. Proposals expire after five minutes. On approval, the server rechecks the patient, account and appointment details before submitting. A change of patient in the conversation expires prior confirmations. Extra billing steps, unsupported visit types or a change in availability can stop a proposal.
3. **Check the result.** The private connector reports success after checking the Meuhedet appointment list. For a move it checks both that the new visit appears and the old one is gone. If the outcome is uncertain, check upcoming appointments before taking further action. The attempt journal blocks automatic replay.
4. **Choose a personal calendar.** A separate action on the confirmed card asks the chat to add, move or remove the event in your preferred calendar. If the calendar or matching event is unclear, the chat is asked to clarify. Hosts with file downloads also offer an `.ics` file for a new booking, containing a generic title, time and clinic. In family mode the description identifies the patient by name. Importing the file saves a snapshot. Later changes require calendar access in the chat or a manual edit.

## Run from a checkout

Build with Node.js 24 or Node.js 22.18 or later. To try the read-only server, run these commands from the checkout. The browser sign-in command prints a private local link. Complete the SMS step in that form.

```sh
npm ci
npm run build
node dist/cli.js login --browser
```

Configure your MCP host to launch the following command, replacing the path with the absolute path to your build.

```json
{
  "mcpServers": {
    "meuhedet-health": {
      "command": "node",
      "args": ["/absolute/path/to/meuhedet-health/dist/cli.js", "mcp", "--read-only"]
    }
  }
}
```

### Choose a server mode

| Arguments after `node dist/cli.js` | Available features |
| --- | --- |
| `mcp --read-only` | Public directory, availability, upcoming and past appointments, visit summaries, labs, prescription history, referrals, doctor correspondence, documents and family-doctor drafts. Sign in through the CLI. |
| `mcp --reschedule-preview` | Read-only catalog plus a check of a proposed move. |
| `mcp --reschedule` | Read-only catalog plus the ability to move an existing visit in a host that supports approval forms. |
| `mcp --reschedule-http` | Private HTTP over a Unix socket for a tunnel. Uses the read-only catalog with move previews. Family profiles, booking, moving, cancellation, sign-in renewal and cards are separately configurable. |
| `mcp` | Default local stdio catalog with in-chat sign-in, the additional medication and approval readers, and a doctor-booking workflow. Execution requires host approval and `MEUHEDET_ENABLE_BOOKING=1`. Its booking-status tool reads the local attempt marker. |

The private ChatGPT tunnel launcher enables booking, rescheduling, cancellation, and their confirmation cards by default. When starting the private HTTP command directly, enable each operation with `MEUHEDET_HTTP_BOOKING`, `MEUHEDET_HTTP_RESCHEDULE`, and `MEUHEDET_HTTP_CANCELLATION` set to `1`. Use `MEUHEDET_HTTP_APPOINTMENT_CARDS=1` for card confirmation in compatible hosts without form elicitation, or `MEUHEDET_HTTP_RESCHEDULE_CARD=1` for move cards alone. See [appointment setup](docs/APPOINTMENTS.md#transfer-an-existing-visit) and the [Linux deployment guide](deploy/mini/README.md).

### Connect ChatGPT through Secure MCP Tunnel

Verified on December 11, 2026, in a personal ChatGPT Free workspace. ChatGPT connected to the private plugin and displayed the Meuhedet sign-in card. After SMS sign-in, the server saved the session and successfully read appointment history.

1. In OpenAI Platform, create a Secure MCP Tunnel and associate it with the intended ChatGPT workspace. Create a restricted runtime API key with **Tunnels → Read and Use**. [OpenAI tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
2. On your private host, give the server and tunnel client access to a private `/run/tunnel` directory and set `MEUHEDET_CONFIG_DIR` to a dedicated session directory. Set `MEUHEDET_HTTP_SIGN_IN=1` and `MEUHEDET_HTTP_SIGN_IN_ALLOW_ENROLLMENT=1` for first-time sign-in in chat. Start `node dist/cli.js mcp --reschedule-http`. Run `tunnel-client` with the tunnel ID and runtime key, pointing it to `url=http://localhost/mcp,channel=main,unix-socket=/run/tunnel/meuhedet-mcp.sock`. The client connects outbound to OpenAI.
3. In **ChatGPT → Plugins → Add → Add custom MCP server**, enter **Meuhedet** as the app name, select **Tunnel**, enter the ID, and create and connect the plugin. Use **No authentication** for the local Unix socket setup with access restricted to the intended workspace.
4. Open the plugin in a chat and ask it to show the Meuhedet sign-in card. Enter your account details and the SMS code in the card.

### Sign-in and account scope

The server uses one local Meuhedet session. In a compatible MCP Apps host, `meuhedet_sign_in` opens a private card where the user requests and enters the SMS code. Set `MEUHEDET_HTTP_SIGN_IN=1` for a private HTTP sign-in card. In a dedicated single-user deployment, `MEUHEDET_HTTP_SIGN_IN_ALLOW_ENROLLMENT=1` also lets the user create the first profile from that card. After reauthentication, a compatible host can continue the pending request from the card. Other options include interactive terminal login, the local browser form and importing your own serialized session. The optional keepalive (`MEUHEDET_SESSION_KEEPALIVE=1` in read-only or private HTTP modes) can keep an active session in use. Meuhedet may still require a fresh sign-in.

### Multiple patient profiles in ChatGPT

The private HTTP connector supports multiple patient profiles by default. Each instance uses one Meuhedet login and can access the owner and the family profiles Meuhedet authorizes for that login. Give each independent Meuhedet login its own private instance and session directory. Set `MEUHEDET_HTTP_FAMILY_PROFILES=0` for owner-only access. On an existing ChatGPT connection, refresh the plugin tools to pick up family profile support.

- **See available profiles.** Ask “Which patient profiles can I use in Meuhedet?”
- **Look up a family member once.** Ask “Show the latest lab results for [family member].” The chat keeps its current selection.
- **Switch for the rest of this chat.** Ask “Switch this chat to [family member] in Meuhedet.” Each new chat starts with the account owner. Other chats keep their own selections.

For appointment changes and temporary visit codes, the confirmation card names the exact patient. A stale card or a reference issued for another patient requires a fresh lookup. After SMS sign-in, a supported interrupted read can resume with its original patient and filters. Appointment changes require fresh confirmation.

Read-only clinical tools return selected fields. Check the official portal when a result is empty or partial. Keep session files, SMS codes and medical records private. See [family profile setup](docs/MCP.md#family-profiles-on-the-private-tunnel) and [authentication and storage](docs/AUTH.md).

## MCP tool reference

All names below use the `meuhedet_` prefix. The host's `tools/list` response shows the tools available in the selected mode.

| Area | Tool names after the prefix |
| --- | --- |
| Session and sign-in | `session_status` checks for a saved local session. `sign_in` opens the sign-in card. |
| Family profiles | `list_profiles` lists authorized patients and the current selection. `select_profile` saves a choice for the current conversation. |
| Cardless visit | `cardless_visit` opens the private card for requesting a temporary visit code. |
| Directory and schedule | `search_doctors`, `search_laboratories`, `appointment_availability`, `future_appointments`, `past_appointments` |
| Appointments | `prepare_appointment`, `execute_appointment`, `prepare_reschedule`, `execute_reschedule`, `prepare_cancellation`, `execute_cancellation`, `booking_status` |
| Lab results | `lab_stickers`, `lab_results`, `lab_result` |
| Prescriptions, medicines and approvals | `prescriptions`, `prescription_history`, `active_medicines`, `purchased_medicines`, `medicine_approvals`, `visit_approvals`, `visit_referrals` |
| Visit summaries (סיכומי ביקור) | `visit_summaries`, `read_visit_summary` |
| Institute results and report pages (תוצאות בדיקות מכונים, including CT, MRI and echocardiograms when available) | `institute_results`, `read_institute_report` |
| Doctor correspondence | `doctor_correspondence`, `read_doctor_document`, `prepare_family_doctor_request` |
| Card controls | `sign_in_action`, `confirm_appointment_card`, `confirm_reschedule_card`, `confirm_cancellation_card` are app-only tools used by their respective cards. |

## CLI and TypeScript

Run `node dist/cli.js help` for CLI commands, including `status`, `logout` and account reads. After building, TypeScript callers can import the authentication and account clients from the package entry point.

```ts
import { MeuhedetAuth, MeuhedetClient } from "meuhedet-health";
```

Run `npm run check` for type checking, the build and tests. The project is licensed under MIT. See the [CLI reference](docs/CLI.md), [MCP setup](docs/MCP.md), [source and validation notes](docs/API-SOURCES.md), and [license](LICENSE).

## Attribution

Based on [orgoldfus/meuhedet-health](https://github.com/orgoldfus/meuhedet-health), which adapted [Oren Yomtov’s Maccabi Health](https://github.com/orenyomtov/maccabi-health) for Meuhedet.
