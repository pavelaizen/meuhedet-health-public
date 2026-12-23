import { cardLanguageInput, cardResourceMetadata, cardToolMetadata } from "./card-host";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { acceptedContent, inputRequired, inputResponse, type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { MeuhedetAppointmentClient, MeuhedetError, ReauthenticationRequired, UpstreamError, scheduledProviderIdPattern,
  type AppointmentChoice, type BookingOutcome, type BookingResult, type CancellationChoice, type CancellationOutcome, type MeuhedetSession,
  type PatientBinding, type PreparedBooking, type PreparedCancellation, type PreparedReplacement, type PreparedReschedule, type ReplacementChoice, type RescheduleChoice, type RescheduleOutcome } from "@meuhedet/core";
import type { AppointmentToolsOptions } from "./appointment-tools";
import type { BookingJournal, BookingState } from "./booking-journal";
import { appointmentCard } from "./appointment-card";
import { patientReference, profileInput, type PatientTarget } from "./patient-context";
import { calendarOffer, type CalendarReview } from "./appointment-calendar";

const approvalSchema = z.object({ approve: z.boolean() }).strict();
const providerId = z.string().regex(scheduledProviderIdPattern);
const time = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
interface PreparedChange<Choice> { choice: Choice; claimKey: string; bookingClaimKey?: string; review: CalendarReview; }
interface Proposal<Prepared> {
  prepared: Prepared;
  authenticatedAt: string;
  expiresAt: number;
  scope: string;
  confirmation?: string;
  cardToken?: string;
  language?: "en" | "ru" | "he";
  replacement?: PreparedReplacement;
  retryClaimKey?: string;
  target?: PatientTarget;
}
export type RescheduleProposals = Map<string, Proposal<PreparedReschedule>>;
export type CancellationProposals = Map<string, Proposal<PreparedCancellation>>;
export type BookingProposals = Map<string, Proposal<PreparedBooking>>;
type Outcome = RescheduleOutcome | CancellationOutcome | BookingOutcome;
interface ChangeClient<Choice, Prepared> {
  prepare(choice: Choice): Promise<Prepared>;
  submit(prepared: Prepared, signal: AbortSignal): Promise<Outcome | BookingResult>;
  exportSession(): Promise<MeuhedetSession>;
  prepareReplacement?(choice: ReplacementChoice): Promise<PreparedReplacement>;
  submitReplacement?(prepared: PreparedReplacement, signal: AbortSignal): Promise<RescheduleOutcome>;
}
interface Change<Choice, Prepared extends PreparedChange<Choice>> {
  name: "reschedule" | "cancellation" | "appointment";
  enableExecution: boolean;
  proposals: Map<string, Proposal<Prepared>>;
  schema: z.ZodType<Choice & { language?: "en" | "ru" | "he"; retryConflict?: true; profileRef?: string; appointmentRef?: string }>;
  prepareDescription: string;
  executeDescription: string;
  approvalLabel: string;
  connect(session: MeuhedetSession, patient?: PatientBinding): ChangeClient<Choice, Prepared>;
  message(prepared: Prepared): string;
}
const output = (value: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value,
});
function priorAttempt(state: BookingState | null, marker: "blocked" | "replayBlocked", retryAvailable = false) {
  if (state === "existing_appointment") return output({
    state, [marker]: true, source: "attempt_journal", appointmentChanged: false, replacementAvailable: false, retryAvailable,
    instruction: "A previous attempt for this slot recorded a conflict, but its replacement details are unavailable. " +
      "No new request was sent to Meuhedet and no confirmation card is pending. " +
      (retryAvailable ? "If the user wants to try the exact slot again, prepare a single fresh confirmation card with retryConflict=true."
        : "Read the calendar before offering another appointment."),
  });
  return output({ state, [marker]: true,
    instruction: "Read the full appointment calendar. A prior attempt cannot be retried automatically." });
}
const cardInstruction = "The interactive Meuhedet card displays the available actions and updates its own status. " +
  "If a text reply is needed, say only the equivalent of ‘See the Meuhedet card for the current status.’ in the conversation language. " +
  "The reply stays in the chat when the card updates. Do not ask the user to confirm in the reply or say the change is pending or complete. " +
  "Do not create a second card, table, status badge, or visual summary.";
const cardMimeType = "text/html;profile=mcp-app";

function supportsForm(server: McpServer): boolean {
  const elicitation = server.server.getClientCapabilities()?.elicitation;
  return !!elicitation && (!!elicitation.form || Object.keys(elicitation).length === 0);
}

function supportsAppCard(server: McpServer): boolean {
  const mimeTypes = server.server.getClientCapabilities()?.extensions?.["io.modelcontextprotocol/ui"]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(cardMimeType);
}

function registerChange<Choice, Prepared extends PreparedChange<Choice>>(
  server: McpServer, options: AppointmentToolsOptions, journal: BookingJournal, change: Change<Choice, Prepared>,
) {
  const { name, proposals, enableExecution } = change;
  const upper = name === "appointment" ? "BOOKING" : name.toUpperCase();
  const prepareTool = "meuhedet_prepare_" + name;
  const executeTool = "meuhedet_execute_" + name;
  const approvalKey = name === "appointment" ? "bookingApproval" : name + "Approval";
  const now = options.now ?? Date.now;
  const card = enableExecution && (options.appointmentCards === true || name === "reschedule" && options.rescheduleCard === true)
    ? appointmentCard(name) : undefined;
  if (card) {
    for (const [index, uri] of [card.uri, ...card.previousUris].entries()) {
      const label = index === 0 ? "card" : "previous-card-" + index;
      server.registerResource("meuhedet-" + name + "-" + label, uri, { mimeType: cardMimeType }, async () => ({
        contents: [{ uri, mimeType: cardMimeType, text: card.markup, _meta: cardResourceMetadata(cardInstruction) }],
      }));
    }
  }
  async function safe<T>(work: () => Promise<T>, continuation?: () => string | undefined): Promise<T | CallToolResult> {
    try { return await work(); }
    catch (error) {
      if (error instanceof ReauthenticationRequired) {
        proposals.clear();
        await options.expireSession?.();
        if (options.signInInstruction) {
          const resumeId = continuation?.();
          return { ...output({ error: { code: error.code, instruction: options.signInInstruction }, ...(resumeId ? { resumeId } : {}) }), isError: true };
        }
      }
      return { ...output({ error: { code: error instanceof MeuhedetError ? error.code : upper + "_FAILED" } }), isError: true };
    }
  }
  async function connected(ctx: ServerContext, profileRef?: string) {
    const session = await options.store.load();
    if (!session) throw new ReauthenticationRequired();
    const scoped = await options.openPatient(session, ctx, profileRef);
    return { ...scoped, client: change.connect(scoped.session, scoped.target?.binding) };
  }
  function active(proposalId: string, ctx: ServerContext) {
    const proposal = proposals.get(proposalId);
    if (!proposal) throw new UpstreamError(upper + "_PROPOSAL_UNKNOWN");
    if (now() >= proposal.expiresAt) {
      proposals.delete(proposalId);
      throw new UpstreamError(upper + "_PROPOSAL_EXPIRED");
    }
    if (proposal.scope !== options.approvalScope(ctx))
      throw new UpstreamError(upper + "_APPROVAL_SCOPE_MISMATCH");
    return proposal;
  }
  async function rebookedCancellationClaim(prepared: Prepared): Promise<string | undefined> {
    const { claimKey, bookingClaimKey } = prepared;
    if (!bookingClaimKey || !await journal.hasConfirmedRebooking?.(claimKey, bookingClaimKey)) return;
    return createHash("sha256").update(JSON.stringify(["cancel-rebooked", claimKey, bookingClaimKey])).digest("hex");
  }

  server.registerTool(prepareTool, {
    description: change.prepareDescription + (card ? " For confirmationMode=card: " + cardInstruction +
      " For other results, follow the returned instruction or report the error directly." : ""),
    inputSchema: change.schema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    ...(card ? { _meta: cardToolMetadata(card.uri) } : {}),
  }, (input, ctx) => safe(() => options.serialize(async () => {
    const { language, retryConflict, profileRef, appointmentRef, ...choice } = input;
    if (options.familyProfiles && enableExecution && !profileRef)
      throw new UpstreamError("PATIENT_PROFILE_REQUIRED");
    const scope = options.approvalScope(ctx);
    if (enableExecution && !scope) throw new UpstreamError(upper + "_APPROVAL_SCOPE_UNAVAILABLE");
    for (const [id, proposal] of proposals) if (now() >= proposal.expiresAt) proposals.delete(id);
    if (proposals.size >= 50) throw new UpstreamError("TOO_MANY_" + upper + "_PROPOSALS");
    const { session, client, target } = await connected(ctx, profileRef);
    if (target && enableExecution && name !== "appointment" && "currentTime" in choice &&
        typeof choice.currentTime === "string" && "providerId" in choice && typeof choice.providerId === "string" &&
        appointmentRef !== options.recordRef(target, "appointment", [choice.providerId, choice.currentTime]))
      throw new UpstreamError("PATIENT_APPOINTMENT_REFERENCE_REQUIRED");
    const prepared = await client.prepare(choice as Choice);
    await options.store.save(await client.exportSession());
    if (!enableExecution)
      return output({ review: prepared.review, executionEnabled: false, appointmentChanged: false, ...(target ? { patient: target.profile } : {}) });
    const form = supportsForm(server);
    const preferCard = name === "appointment" || name === "cancellation";
    const confirmationCard = card && (!form || preferCard && supportsAppCard(server)) ? card : undefined;
    const state = await journal.status(prepared.claimKey);
    let retryClaimKey: string | undefined;
    if (state === "cancelled" && name === "cancellation") {
      retryClaimKey = await rebookedCancellationClaim(prepared);
      if (!retryClaimKey) return output({
        state: "rebooking_unverified", priorState: state, blocked: true, source: "attempt_journal", appointmentChanged: false,
        instruction: "This visit is listed in the current calendar. The completed cancellation belongs to an earlier attempt. " +
          "A later booking for this exact slot could not be verified. No new cancellation was sent.",
      });
      const retryState = await journal.status(retryClaimKey);
      if (retryState) return priorAttempt(retryState, "blocked");
    } else if (state === "existing_appointment" && name === "appointment") {
      const key = createHash("sha256").update("booking-conflict-retry:" + prepared.claimKey).digest("hex");
      const retryState = await journal.status(key);
      if (retryState) return priorAttempt(retryState, "blocked");
      const retryAvailable = !!confirmationCard && !!client.submitReplacement && prepared.review.providerId.startsWith("2_");
      if (!retryConflict || !retryAvailable) return priorAttempt(state, "blocked", retryAvailable);
      retryClaimKey = key;
    } else if (state) {
      return priorAttempt(state, "blocked");
    } else if (retryConflict) {
      throw new UpstreamError("BOOKING_CONFLICT_RETRY_UNAVAILABLE");
    }
    const proposalId = randomUUID();
    const expiresAt = now() + 300_000;
    const cardToken = confirmationCard ? randomBytes(32).toString("base64url") : undefined;
    proposals.set(proposalId, { prepared, authenticatedAt: session.authenticatedAt, expiresAt, scope: scope!, cardToken, language, retryClaimKey, target });
    const details = { proposalId, review: prepared.review, ...(target ? { patientName: target.profile.name } : {}), expiresAt: new Date(expiresAt).toISOString() };
    if (confirmationCard && cardToken) return {
      ...output({ confirmationMode: "card", appointmentChanged: false, instruction: cardInstruction, ...(target ? { patient: target.profile } : {}) }),
      _meta: { appointmentCard: { ...details, language, ...(name === "appointment" && retryClaimKey ? { retryConflict: true } : {}),
        calendar: calendarOffer(prepared.review, proposalId, now(), language, target?.profile.name) }, [confirmationCard.tokenKey]: cardToken },
    };
    return output({ ...details, appointmentChanged: false, ...(form ? {
      confirmationMode: "form", ...(language ? { language } : {}),
      instruction: `Call ${executeTool} with this proposalId to open the chat's confirmation form. The appointment changes only after the user approves it.`,
    } : {}) });
  }), () => options.rememberResume(ctx, input.profileRef, { tool: prepareTool, args: { ...input } })));

  if (!enableExecution) return;
  async function replaceApproved(proposal: Proposal<Prepared>, client: ChangeClient<Choice, Prepared>, signal: AbortSignal) {
    if (!proposal.replacement || !client.prepareReplacement || !client.submitReplacement)
      throw new UpstreamError("REPLACEMENT_UNAVAILABLE");
    const fresh = await client.prepareReplacement(proposal.replacement.choice);
    if (JSON.stringify(fresh) !== JSON.stringify(proposal.replacement))
      throw new UpstreamError("REPLACEMENT_PROPOSAL_CHANGED");
    await options.store.save(await client.exportSession());
    if (signal.aborted || now() >= proposal.expiresAt) throw new UpstreamError("BOOKING_PROPOSAL_EXPIRED");
    if (!await journal.claim(fresh.claimKey))
      return output({ state: await journal.status(fresh.claimKey), replayBlocked: true });
    let state: RescheduleOutcome = "outcome_uncertain";
    try {
      state = await client.submitReplacement(fresh, signal);
      await options.store.save(await client.exportSession());
      await journal.settle(fresh.claimKey, state);
    } catch { state = "outcome_uncertain"; }
    return output({ state, ...(proposal.target ? { patient: proposal.target.profile } : {}) });
  }

  function submitApproved(proposal: Proposal<Prepared>, ctx: ServerContext) {
    return options.serialize(async () => {
      const signal = ctx.mcpReq.signal;
      const { session, client, target } = await connected(ctx, proposal.target?.profile.profileRef);
      if (proposal.target && (target?.profile.profileRef !== proposal.target.profile.profileRef || target.revision !== proposal.target.revision))
        throw new UpstreamError("PATIENT_CONTEXT_CHANGED");
      if (session.authenticatedAt !== proposal.authenticatedAt)
        throw new UpstreamError(upper + "_ACCOUNT_CHANGED");
      if (proposal.replacement) return replaceApproved(proposal, client, signal);
      const fresh = await client.prepare(proposal.prepared.choice);
      if (JSON.stringify(fresh) !== JSON.stringify(proposal.prepared))
        throw new UpstreamError(upper + "_PROPOSAL_CHANGED");
      await options.store.save(await client.exportSession());
      if (signal.aborted) throw new UpstreamError(name === "cancellation" ? "CANCELLATION_ABORTED" : "RESCHEDULE_CANCELLED");
      if (now() >= proposal.expiresAt) throw new UpstreamError(upper + "_PROPOSAL_EXPIRED");
      if (proposal.retryClaimKey) {
        if (name === "cancellation") {
          if (proposal.retryClaimKey !== await rebookedCancellationClaim(fresh))
            throw new UpstreamError("CANCELLATION_PROPOSAL_CHANGED");
        } else if (await journal.status(fresh.claimKey) !== "existing_appointment") {
          throw new UpstreamError("BOOKING_CONFLICT_RETRY_UNAVAILABLE");
        }
      }
      const claimKey = proposal.retryClaimKey ?? fresh.claimKey;
      if (!await journal.claim(claimKey)) return priorAttempt(await journal.status(claimKey), "replayBlocked");
      let outcome: Outcome = "outcome_uncertain";
      try {
        const result = await client.submit(fresh, signal);
        outcome = typeof result === "object" ? result.state : result;
        await options.store.save(await client.exportSession());
        await journal.settle(claimKey, outcome);
        if (typeof result === "object" && (proposal.cardToken || supportsForm(server)) && client.submitReplacement && !signal.aborted &&
            proposals.size < 50 && !await journal.status(result.replacement.claimKey)) {
          const proposalId = randomUUID();
          const cardToken = proposal.cardToken ? randomBytes(32).toString("base64url") : undefined;
          const expiresAt = now() + 300_000;
          proposals.set(proposalId, { ...proposal, cardToken, expiresAt, confirmation: undefined, replacement: result.replacement });
          const details = { proposalId, expiresAt: new Date(expiresAt).toISOString(), review: result.replacement.review,
            ...(proposal.target ? { patientName: proposal.target.profile.name } : {}) };
          const status = { state: outcome, replacementAvailable: true, appointmentChanged: false,
            ...(proposal.target ? { patient: proposal.target.profile } : {}) };
          if (!cardToken) return output({ ...status, ...details, confirmationMode: "form",
            instruction: `Meuhedet offered to replace the existing visit. Call ${executeTool} with this proposalId to show both visits in a separate confirmation form.` });
          return {
            ...output({ ...status, instruction: "Meuhedet offered to replace the existing appointment. Wait for separate approval in the private card." }),
            _meta: { replacementCard: { ...details, approvalToken: cardToken, language: proposal.language,
              calendar: calendarOffer(result.replacement.review, proposalId, now(), proposal.language, proposal.target?.profile.name) } },
          };
        }
      } catch {
        outcome = "outcome_uncertain";
      }
      return output(outcome === "rescheduled" || outcome === "cancelled" || outcome === "booked" ? {
        state: outcome, review: fresh.review, ...(proposal.target ? { patient: proposal.target.profile } : {}),
        instruction: "Offer to add, update or remove this event in the user's preferred calendar. Wait for their choice. Resolve ambiguous matches with the user.",
      } : {
        state: outcome, instruction: "Read the appointment calendar. Do not automatically repeat this attempt.",
      });
    });
  }
  function submitWithRecovery(proposal: Proposal<Prepared>, ctx: ServerContext) {
    // Reconcile the calendar after reauthentication. The approved write must not be replayed.
    return safe(() => submitApproved(proposal, ctx), () => options.rememberResume(ctx, proposal.target?.profile.profileRef,
      { tool: "meuhedet_future_appointments", args: {} }));
  }

  const writeAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
  server.registerTool(executeTool, {
    description: change.executeDescription,
    inputSchema: z.object({ proposalId: z.uuid() }).strict(),
    annotations: writeAnnotations,
  }, ({ proposalId }, ctx) => safe(async () => {
    const proposal = active(proposalId, ctx);
    if (proposal.cardToken) return output({ state: "card_confirmation_required", appointmentChanged: false,
      instruction: cardInstruction });
    if (!supportsForm(server)) throw new UpstreamError(upper + "_APPROVAL_UNAVAILABLE");
    const responses = ctx.mcpReq.inputResponses;
    if (inputResponse(responses, approvalKey).kind === "missing") {
      const nonce = randomUUID();
      proposal.confirmation = nonce;
      const replacement = proposal.replacement?.review;
      const message = replacement ? [
        "Заменить существующий приём в Meuhedet? Время указано по Израилю.",
        `Текущий приём: ${replacement.oldDoctor}, ${replacement.oldClinic}, ${replacement.currentTime}`,
        `Новый приём: ${replacement.doctor}, ${replacement.clinic}, ${replacement.fromTime} – ${replacement.toTime}`,
      ].join("\n") : change.message(proposal.prepared);
      return inputRequired({
        requestState: await options.mintApproval(proposalId, nonce, ctx),
        inputRequests: { [approvalKey]: inputRequired.elicit({ mode: "form", message: [proposal.target && "Пациент: " + proposal.target.profile.name, message].filter(Boolean).join("\n"),
          requestedSchema: { type: "object", properties: { approve: { type: "boolean", title: replacement ? "Подтверждаю замену" : change.approvalLabel } }, required: ["approve"] },
        }) },
      });
    }
    const state = ctx.mcpReq.requestState<{ proposalId: string; nonce: string }>();
    if (!proposal.confirmation || state?.proposalId !== proposalId || state.nonce !== proposal.confirmation)
      throw new UpstreamError(upper + "_APPROVAL_INVALID");
    proposals.delete(proposalId);
    if (acceptedContent(responses, approvalKey, approvalSchema)?.approve !== true)
      return output({ state: "not_approved", appointmentChanged: false });
    return submitWithRecovery(proposal, ctx);
  }));
  if (card) {
    server.registerTool(card.tool, {
      description: "Submit the exact prepared Meuhedet change from its card after the user presses the confirmation button.",
      inputSchema: z.object({ proposalId: z.uuid(), approvalToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
      annotations: writeAnnotations, _meta: { ui: { visibility: ["app"] } },
    }, ({ proposalId, approvalToken }, ctx) => safe(async () => {
      const proposal = active(proposalId, ctx);
      if (!proposal.cardToken || proposal.cardToken !== approvalToken)
        throw new UpstreamError(upper + "_APPROVAL_INVALID");
      proposals.delete(proposalId);
      return submitWithRecovery(proposal, ctx);
    }));
  }
}

export function registerRescheduleTools(server: McpServer, options: AppointmentToolsOptions, journal: BookingJournal) {
  const enableExecution = options.allowReschedule === true;
  const appointments = options.rescheduling ?? ((session, patient) =>
    new MeuhedetAppointmentClient({ session, patient, allowReschedule: enableExecution, now: options.now }));
  registerChange<RescheduleChoice, PreparedReschedule>(server, options, journal, {
    name: "reschedule",
    enableExecution,
    proposals: options.rescheduleProposals,
    schema: z.object({ profileRef: profileInput, appointmentRef: patientReference.optional(), providerId, currentTime: time, newTime: time, language: cardLanguageInput }).strict(),
    prepareDescription: "Check one existing in-person visit and a different future slot for the same doctor and clinic or the same laboratory. Use the providerId and appointmentRef from future appointments for the same patient (2_ doctor, 6_ laboratory) and exact ISO timestamps in Israel time. Prepares a review without holding or changing either slot.",
    executeDescription: "Ask the MCP host for human confirmation of the exact prepared transfer. Only an accepted server-bound approval can send one update. Does not cancel or create an appointment separately.",
    approvalLabel: "Подтверждаю этот перенос",
    connect: (session, patient) => {
      const client = appointments(session, patient);
      return { prepare: choice => client.prepareReschedule(choice), submit: (prepared, signal) => client.submitReschedule(prepared, signal),
        exportSession: () => client.exportSession() };
    },
    message: ({ review }) => {
      const lines = ["Подтвердить перенос одного приёма Meuhedet? Время указано по Израилю.",
        `${review.serviceKind === "laboratory" ? "Лаборатория" : "Врач"}: ${review.doctor}`, `Клиника: ${review.clinic}`,
        `Текущий приём: ${review.currentTime}`, `Новое время: ${review.newTime} – ${review.endTime}`];
      if (review.referralRequiredForFirstVisit) lines.push("На первый визит Meuhedet просит взять направление от лечащего врача.");
      return lines.join("\n");
    },
  });
}
export function registerCancellationTools(server: McpServer, options: AppointmentToolsOptions, journal: BookingJournal) {
  const appointments = options.cancellations ?? ((session, patient) =>
    new MeuhedetAppointmentClient({ session, patient, allowCancellation: true, now: options.now }));
  registerChange<CancellationChoice, PreparedCancellation>(server, options, journal, {
    name: "cancellation",
    enableExecution: true,
    proposals: options.cancellationProposals,
    schema: z.object({ profileRef: profileInput, appointmentRef: patientReference.optional(), providerId, currentTime: time, language: cardLanguageInput }).strict(),
    prepareDescription: "Check whether one existing in-person doctor or laboratory visit supports cancellation. Use the providerId, appointmentRef and exact Israel timestamp from future appointments for the same patient. No appointment is changed by this check.",
    executeDescription: "Request human confirmation of the exact prepared cancellation. On approved input only, cancel that single appointment and verify the calendar. A new appointment will not be created.",
    approvalLabel: "Подтверждаю отмену",
    connect: (session, patient) => {
      const client = appointments(session, patient);
      return { prepare: choice => client.prepareCancellation(choice), submit: (prepared, signal) => client.submitCancellation(prepared, signal),
        exportSession: () => client.exportSession() };
    },
    message: ({ review }) => ["Отменить приём Meuhedet? После отмены запись пропадёт из твоих приёмов.",
      `${review.serviceKind === "laboratory" ? "Лаборатория" : "Врач"}: ${review.doctor}`,
      `Клиника: ${review.clinic}`, `Дата и время по Израилю: ${review.currentTime}`].join("\n"),
  });
}

export function registerBookingTools(server: McpServer, options: AppointmentToolsOptions, journal: BookingJournal) {
  const appointments = options.bookings ?? ((session, patient) =>
    new MeuhedetAppointmentClient({ session, patient, allowBooking: true, allowReschedule: options.allowReschedule === true, now: options.now }));
  registerChange<AppointmentChoice, PreparedBooking>(server, options, journal, {
    name: "appointment",
    enableExecution: true,
    proposals: options.bookingProposals,
    schema: z.object({ profileRef: profileInput, providerId, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), fromTime: time, toTime: time,
      language: cardLanguageInput, retryConflict: z.literal(true).optional().describe(
        "Prepare one fresh confirmation card only if a prior result says retryAvailable and the user wants to try this exact slot again."),
    }).strict(),
    prepareDescription: "Prepare a new in-person visit with a doctor or laboratory using the exact providerId, Israel date and times obtained from availability. No slot is held or booked.",
    executeDescription: "Open the same-chat confirmation form for the prepared visit and exact slot. Only verified approval can book this appointment. The server checks the calendar after one request.",
    approvalLabel: "Подтверждаю запись на этот приём",
    connect: (session, patient) => {
      const client = appointments(session, patient);
      return { prepare: choice => client.prepareBooking(choice), submit: (prepared, signal) => client.submitBooking(prepared, signal),
        ...(options.allowReschedule && typeof client.prepareReplacement === "function" && typeof client.submitReplacement === "function" ? {
          prepareReplacement: client.prepareReplacement.bind(client),
          submitReplacement: client.submitReplacement.bind(client),
        } : {}),
        exportSession: () => client.exportSession() };
    },
    message: ({ review }) => {
      const details = ["Подтвердить новую очную запись в Meuhedet?",
        `${review.serviceKind === "laboratory" ? "Лаборатория" : "Врач"}: ${review.doctor}`];
      if (review.specialization) details.push(`Специальность: ${review.specialization}`);
      details.push(`Клиника: ${review.clinic}`, `Дата и время по Израилю: ${review.fromTime} – ${review.toTime}`);
      if (review.referralRequiredForFirstVisit) details.push("На первый визит Meuhedet просит взять направление от лечащего врача.");
      if (review.preferClinicForMoles) details.push("Для консультации по родинкам Meuhedet рекомендует очный визит. Выбран очный приём.");
      return details.join("\n");
    },
  });
}
