import { appointmentActions, appointmentCopy, appointmentPreparationCopy, replacementCopy } from "./appointment-copy";
import { cardLanguage, cardStyles } from "./presentation";

export type AppointmentAction = keyof typeof appointmentActions;

/** hostScript supplies the trusted browser adapter. Never pass user or remote content here. */
export function renderAppointmentCard(action: AppointmentAction, hostScript: string): string {
  const { labels, outcome } = appointmentActions[action];
  return `
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  ${cardStyles}
  #provider { font-weight: 650; margin-block-start: 8px; }
  #clinic, #specialization, dt { color: var(--card-secondary); }
  dl { margin-block: 12px; padding: 10px 12px; display: grid; gap: 8px;
    background: var(--card-surface); border-radius: var(--border-radius-md, 10px); }
  dd { font-weight: 600; font-variant-numeric: tabular-nums; }
  #confirm, #calendar { margin-block-start: 12px; }
  #calendar-copy { width: 100%; margin-block-start: 8px; }
</style>
<div id="appointment">
<section id="preparation" lang="ru">
  <p id="preparation-status" role="status" aria-live="polite">${appointmentPreparationCopy.ru.waiting}</p>
</section>
<section id="card" lang="ru" aria-labelledby="title" hidden>
  <h2 id="title">${labels.ru.title}</h2>
  <p id="patient" dir="auto" hidden></p>
  <p id="provider" dir="auto"></p>
  <p id="specialization" dir="auto" hidden></p>
  <p id="clinic" dir="auto"></p>
  <dl>
    <div id="existing" hidden><dt id="current-label">Текущая запись по Израилю</dt><dd id="current-provider" dir="auto" hidden></dd><dd id="current"></dd></div>
    <div id="proposed" hidden><dt id="target-label">Новое время по Израилю</dt><dd id="target-provider" dir="auto" hidden></dd><dd id="target"></dd></div>
  </dl>
  <p id="referral" hidden>На первый визит Meuhedet просит взять направление.</p>
  <p id="clinicNotice" hidden>Для консультации по родинкам Meuhedet рекомендует очный визит.</p>
  <button id="confirm" class="primary" type="button" disabled>${labels.ru.button}</button>
  <p id="status" role="status" aria-live="polite"></p>
  <div id="calendar" hidden>
    <button type="button" id="calendar-chat">${labels.ru.calendar}</button>
    <button type="button" id="calendar-file" hidden>Скачать .ics</button>
    <p id="calendar-status" aria-live="polite"></p>
    <textarea id="calendar-copy" aria-label="Запрос для чата" rows="4" readonly hidden></textarea>
  </div>
</section>
</div>
<script>
  const card = document.getElementById("card");
  const preparation = document.getElementById("preparation");
  const preparationStatus = document.getElementById("preparation-status");
  const confirmButton = document.getElementById("confirm");
  const statusText = document.getElementById("status");
  const labelsByLanguage = ${JSON.stringify(labels)};
  const copy = ${JSON.stringify(appointmentCopy)};
  const preparationCopy = ${JSON.stringify(appointmentPreparationCopy)};
  const initialOutcome = ${JSON.stringify(outcome)};
  const replacementLabels = ${JSON.stringify(replacementCopy)};
  let outcome = initialOutcome, replacement = false;
  let labels = labelsByLanguage.ru, text = copy.ru;
  ${hostScript}
  ${cardLanguage}
  let proposal, used = false, expiryTimer;
  let savedReplacement;

  let calendarOffer, downloadable = false;
  const calendarPanel = document.getElementById("calendar");
  const chatButton = document.getElementById("calendar-chat");
  const fileButton = document.getElementById("calendar-file");
  const calendarStatus = document.getElementById("calendar-status");
  const copyText = document.getElementById("calendar-copy");

  function showOutcome(state) {
    used = true;
    proposal = undefined;
    clearTimeout(expiryTimer);
    confirmButton.disabled = true;
    confirmButton.hidden = true;
    if (state === outcome) {
      statusText.textContent = labels.success;
      calendarPanel.hidden = !calendarOffer;
      fileButton.hidden = !(downloadable && calendarOffer?.file);
      document.getElementById("current-label").textContent = text.previous;
      document.getElementById("target-label").textContent = text.confirmed;
    } else if (state === "old_appointment_observed") {
      statusText.textContent = text.stillBooked;
    } else if (state === "patient_changed") {
      statusText.textContent = text.patientChanged;
    } else if (state === "sign_in_required") {
      statusText.textContent = preparationCopy[card.lang].signIn;
    } else statusText.textContent = state === "expired" ? text.expired : text.uncertain;
  }

  let hasReview = false;
  function showPreparationStatus(status, requestedLanguage) {
    if (hasReview) return;
    const language = selectCardLanguage(preparation, requestedLanguage, "ru");
    preparationStatus.textContent = preparationCopy[language][status];
  }

  function render(details) {
    if (used || !details?.review || (replacement && !details.review.oldDoctor)) return;
    const saved = host.savedState();
    if (!details.review.oldDoctor && saved?.replacement?.bookingProposalId === details.proposalId &&
        saved.replacement.view?.review?.oldDoctor) {
      savedReplacement = saved.replacement;
      details = savedReplacement.view;
    }
    replacement = !!details.review.oldDoctor;
    outcome = replacement ? "rescheduled" : initialOutcome;
    const language = selectCardLanguage(card, details.language, "ru");
    labels = replacement ? replacementLabels[language] : labelsByLanguage[language];
    text = copy[language];
    document.getElementById("title").textContent = labels.title;
    const patient = document.getElementById("patient");
    patient.hidden = !details.patientName;
    patient.textContent = details.patientName ? text.patient + ": " + details.patientName : "";
    confirmButton.textContent = details.patientName ? labels.button + " · " + details.patientName : labels.button;
    chatButton.textContent = labels.calendar;
    fileButton.textContent = text.download;
    copyText.setAttribute?.("aria-label", text.copy);
    document.getElementById("current-label").textContent = text.current;
    document.getElementById("target-label").textContent = text.target;
    document.getElementById("referral").textContent = text.referral;
    document.getElementById("clinicNotice").textContent = text.clinicNotice;
    const date = new Intl.DateTimeFormat(language, { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jerusalem" });
    const time = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
    const review = details.review;
    calendarOffer = details.calendar;
    document.getElementById("provider").textContent = replacement ? "" : review.doctor;
    document.getElementById("clinic").textContent = replacement ? "" : review.clinic;
    if (replacement) {
      const currentProvider = document.getElementById("current-provider");
      const targetProvider = document.getElementById("target-provider");
      currentProvider.textContent = [review.oldDoctor, review.oldClinic].filter(Boolean).join(" · ");
      targetProvider.textContent = [review.doctor, review.clinic].filter(Boolean).join(" · ");
      currentProvider.hidden = false;
      targetProvider.hidden = false;
    }
    const specialization = document.getElementById("specialization");
    specialization.hidden = !review.specialization;
    specialization.textContent = review.specialization ?? "";
    if (review.currentTime) {
      document.getElementById("current").textContent = date.format(new Date(review.currentTime));
      document.getElementById("existing").hidden = false;
    }
    const start = review.newTime ?? review.fromTime;
    const end = review.endTime ?? review.toTime;
    if (start && end) {
      document.getElementById("target").textContent = date.format(new Date(start)) + "–" + time.format(new Date(end));
      document.getElementById("proposed").hidden = false;
    }
    document.getElementById("referral").hidden = !review.referralRequiredForFirstVisit;
    document.getElementById("clinicNotice").hidden = !review.preferClinicForMoles;
    hasReview = true;
    preparation.hidden = true;
    card.hidden = false;
    if (saved && saved.proposalId === details.proposalId && saved.state && saved.state !== "replacement_available") {
      showOutcome(saved.state);
      return;
    }
    const approvalToken = details.approvalToken;
    const remaining = Date.parse(details.expiresAt) - Date.now();
    clearTimeout(expiryTimer);
    if (!approvalToken || !(remaining > 0)) {
      proposal = undefined;
      confirmButton.disabled = true;
      statusText.textContent = approvalToken ? text.expired : text.missingApproval;
      return;
    }
    proposal = { proposalId: details.proposalId, approvalToken };
    confirmButton.disabled = false;
    statusText.textContent = replacement ? replacementLabels[language].offered : details.retryConflict ? text.retryConflict : "";
    expiryTimer = setTimeout(() => {
      proposal = undefined;
      confirmButton.disabled = true;
      statusText.textContent = text.expired;
    }, remaining);
  }

  const host = connectAppointmentCard({
    render,
    showPreparationStatus,
    teardown() {
      calendarOffer = undefined;
      calendarPanel.hidden = true;
      proposal = undefined;
      confirmButton.disabled = true;
      clearTimeout(expiryTimer);
    },
  });

  function saveOutcome(proposalId, state) {
    const replacement = savedReplacement && {
      bookingProposalId: savedReplacement.bookingProposalId,
      view: { ...savedReplacement.view, approvalToken: undefined },
    };
    host.saveState({ proposalId, state, ...(replacement ? { replacement } : {}) });
  }

  confirmButton.addEventListener("click", async event => {
    if (!event.isTrusted || !proposal || used) return;
    const args = proposal;
    proposal = undefined;
    used = true;
    clearTimeout(expiryTimer);
    confirmButton.disabled = true;
    statusText.textContent = labels.busy;
    saveOutcome(args.proposalId, "attempting");
    let state = "outcome_uncertain", resumeId;
    try {
      const data = await host.confirm(args);
      if (!replacement && data?.state === "existing_appointment" && data.replacementCard?.review?.oldDoctor) {
        savedReplacement = { bookingProposalId: args.proposalId, view: data.replacementCard };
        host.saveState({ proposalId: data.replacementCard.proposalId,
          state: "replacement_available", replacement: savedReplacement });
        used = false;
        render(data.replacementCard);
        void host.reportOutcome("replacement_available", statusText.textContent).catch(() => {});
        return;
      }
      if (data?.state === outcome || data?.state === "old_appointment_observed") state = data.state;
      else if (data?.error?.code === "REAUTHENTICATION_REQUIRED") {
        state = "sign_in_required";
        resumeId = data.resumeId;
      }
      else if (["PATIENT_CONTEXT_CHANGED", "PATIENT_PROFILE_UNAVAILABLE", "ACCOUNT_CONTEXT_MISMATCH"].includes(data?.error?.code))
        state = "patient_changed";
      else if (["RESCHEDULE_PROPOSAL_EXPIRED", "CANCELLATION_PROPOSAL_EXPIRED", "BOOKING_PROPOSAL_EXPIRED"].includes(data?.error?.code))
        state = "expired";
    } catch {
      // A failed bridge response is not evidence that the write was rejected.
    }
    showOutcome(state);
    saveOutcome(args.proposalId, state);
    void host.reportOutcome(state, statusText.textContent, resumeId).catch(() => {});
  });

  chatButton.addEventListener("click", async event => {
    if (!event.isTrusted || calendarPanel.hidden || chatButton.disabled || !calendarOffer) return;
    chatButton.disabled = true;
    try {
      await host.sendMessage(calendarOffer.prompt);
      calendarStatus.textContent = text.sent;
    } catch {
      calendarStatus.textContent = text.copyInstead;
      copyText.value = calendarOffer.prompt;
      copyText.hidden = false;
    }
  });

  fileButton.addEventListener("click", async event => {
    if (!event.isTrusted || calendarPanel.hidden || fileButton.hidden || fileButton.disabled || !calendarOffer?.file) return;
    fileButton.disabled = true;
    try {
      await host.downloadCalendar(calendarOffer.file);
      calendarStatus.textContent = text.downloaded;
    } catch { calendarStatus.textContent = text.downloadFailed; }
    finally { fileButton.disabled = false; }
  });

  host.start(document.getElementById("appointment"), canDownload => {
    downloadable = canDownload;
    fileButton.hidden = calendarPanel.hidden || !(downloadable && calendarOffer?.file);
  }).catch(() => showPreparationStatus("disconnected"));
</script>`;
}
