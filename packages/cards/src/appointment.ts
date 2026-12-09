const cardLabels = {
  reschedule: { title: "Подтверждение переноса в Meuhedet", button: "Подтвердить перенос",
    busy: "Проверяем запись и отправляем перенос…",
    success: "Перенос подтверждён в календаре Meuhedet.", outcome: "rescheduled" },
  cancellation: { title: "Подтверждение отмены в Meuhedet", button: "Подтвердить отмену",
    busy: "Проверяем запись и отправляем отмену…",
    success: "Запись отменена в календаре Meuhedet.", outcome: "cancelled" },
  appointment: { title: "Подтверждение новой записи в Meuhedet", button: "Подтвердить запись",
    busy: "Проверяем окно и отправляем запись…",
    success: "Новая запись подтверждена в календаре Meuhedet.", outcome: "booked" },
};

export type AppointmentAction = keyof typeof cardLabels;

/** hostScript supplies the trusted browser adapter. Never pass user or remote content here. */
export function renderAppointmentCard(action: AppointmentAction, hostScript: string): string {
  const labels = cardLabels[action];
  return `
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font: 15px/1.45 system-ui, sans-serif; }
  body { margin: 0; color: light-dark(#202720, #e8ece8); }
  section { padding: 16px; }
  h2, p, dl, dd { margin: 0; }
  h2 { font-size: 17px; font-weight: 650; }
  p { margin-top: 6px; }
  dl { margin: 16px 0; display: grid; gap: 8px; }
  dt { color: light-dark(#576358, #b8c3b9); }
  dd { font-weight: 600; font-variant-numeric: tabular-nums; }
  button { min-height: 44px; padding: 8px 14px; border: 1px solid light-dark(#20543d, #9bd0ac); border-radius: 8px;
    background: light-dark(#20543d, #9bd0ac); color: light-dark(white, #142a1b); font: inherit; font-weight: 600; }
  #calendar { margin-top: 12px; }
  #calendar-copy { width: 100%; box-sizing: border-box; }
  button:disabled { opacity: .6; }
</style>
<section id="card" lang="ru" aria-labelledby="title" hidden>
  <h2 id="title">${labels.title}</h2>
  <p id="provider" dir="auto"></p>
  <p id="specialization" dir="auto" hidden></p>
  <p id="clinic" dir="auto"></p>
  <dl>
    <div id="existing" hidden><dt id="current-label">Текущая запись по Израилю</dt><dd id="current"></dd></div>
    <div id="proposed" hidden><dt id="target-label">Новое время по Израилю</dt><dd id="target"></dd></div>
  </dl>
  <p id="referral" hidden>На первый визит Meuhedet просит взять направление.</p>
  <p id="clinicNotice" hidden>Для консультации по родинкам Meuhedet рекомендует очный визит.</p>
  <button id="confirm" type="button" disabled>${labels.button}</button>
  <p id="status" role="status" aria-live="polite"></p>
  <div id="calendar" hidden>
    <button type="button" id="calendar-chat">${action === "appointment" ? "Добавить в мой календарь" : action === "reschedule" ? "Перенести в моём календаре" : "Удалить из моего календаря"}</button>
    <button type="button" id="calendar-file" hidden>Скачать .ics</button>
    <p id="calendar-status" aria-live="polite"></p>
    <textarea id="calendar-copy" aria-label="Запрос для чата" rows="4" readonly hidden></textarea>
  </div>
</section>
<script>
  const card = document.getElementById("card");
  const confirmButton = document.getElementById("confirm");
  const statusText = document.getElementById("status");
  const labels = ${JSON.stringify(labels)};
  ${hostScript}
  const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jerusalem" });
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
  const expired = "Срок подтверждения истёк. Запросите новое предложение.";
  const uncertain = "Операция не подтверждена. Проверьте записи в Meuhedet перед повторной попыткой.";
  let proposal, used = false, expiryTimer;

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
    if (state === labels.outcome) {
      statusText.textContent = labels.success;
      calendarPanel.hidden = !calendarOffer;
      fileButton.hidden = !(downloadable && calendarOffer?.file);
      document.getElementById("current-label").textContent = "Прежняя запись по Израилю";
      document.getElementById("target-label").textContent = "Подтверждённая запись по Израилю";
    } else if (state === "old_appointment_observed") {
      statusText.textContent = "В календаре Meuhedet по-прежнему действует исходная запись.";
    } else statusText.textContent = state === "expired" ? expired : uncertain;
  }

  function render(details) {
    if (used || !details?.review) return;
    const review = details.review;
    calendarOffer = details.calendar;
    document.getElementById("provider").textContent = review.doctor;
    document.getElementById("clinic").textContent = review.clinic;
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
    card.hidden = false;
    const saved = host.savedState();
    if (saved && saved.proposalId === details.proposalId && saved.state) {
      showOutcome(saved.state);
      return;
    }
    const approvalToken = details.approvalToken;
    const remaining = Date.parse(details.expiresAt) - Date.now();
    clearTimeout(expiryTimer);
    if (!approvalToken || !(remaining > 0)) {
      proposal = undefined;
      confirmButton.disabled = true;
      statusText.textContent = approvalToken ? expired : "Этот чат не передал данные для подтверждения.";
      return;
    }
    proposal = { proposalId: details.proposalId, approvalToken };
    confirmButton.disabled = false;
    statusText.textContent = "";
    expiryTimer = setTimeout(() => {
      proposal = undefined;
      confirmButton.disabled = true;
      statusText.textContent = expired;
    }, remaining);
  }

  const host = connectAppointmentCard({
    render,
    teardown() {
      calendarOffer = undefined;
      calendarPanel.hidden = true;
      proposal = undefined;
      confirmButton.disabled = true;
      clearTimeout(expiryTimer);
    },
  });

  confirmButton.addEventListener("click", async event => {
    if (!event.isTrusted || !proposal || used) return;
    const args = proposal;
    proposal = undefined;
    used = true;
    clearTimeout(expiryTimer);
    confirmButton.disabled = true;
    statusText.textContent = labels.busy;
    host.saveState({ proposalId: args.proposalId, state: "attempting" });
    let state = "outcome_uncertain";
    try {
      const data = await host.confirm(args);
      if (data?.state === labels.outcome || data?.state === "old_appointment_observed") state = data.state;
      else if (["RESCHEDULE_PROPOSAL_EXPIRED", "CANCELLATION_PROPOSAL_EXPIRED", "BOOKING_PROPOSAL_EXPIRED"].includes(data?.error?.code))
        state = "expired";
    } catch {
      // A failed bridge response is not evidence that the write was rejected.
    }
    showOutcome(state);
    host.saveState({ proposalId: args.proposalId, state });
    void host.reportOutcome(state, statusText.textContent).catch(() => {});
  });

  chatButton.addEventListener("click", async event => {
    if (!event.isTrusted || calendarPanel.hidden || chatButton.disabled || !calendarOffer) return;
    chatButton.disabled = true;
    try {
      await host.sendMessage(calendarOffer.prompt);
      calendarStatus.textContent = "Запрос передан в чат. Результат изменения календаря появится в разговоре.";
    } catch {
      calendarStatus.textContent = "Можно скопировать запрос и отправить его в чат.";
      copyText.value = calendarOffer.prompt;
      copyText.hidden = false;
    }
  });

  fileButton.addEventListener("click", async event => {
    if (!event.isTrusted || calendarPanel.hidden || fileButton.hidden || fileButton.disabled || !calendarOffer?.file) return;
    fileButton.disabled = true;
    try {
      await host.downloadCalendar(calendarOffer.file);
      calendarStatus.textContent = "Откройте файл в своём календаре и сохраните событие.";
    } catch { calendarStatus.textContent = "Скачивание не удалось. Запросите добавление через чат."; }
    finally { fileButton.disabled = false; }
  });

  host.start(card, canDownload => {
    downloadable = canDownload;
    fileButton.hidden = calendarPanel.hidden || !(downloadable && calendarOffer?.file);
  }).catch(() => {
    card.hidden = false;
    statusText.textContent = "Не удалось подключить карточку к чату.";
  });
</script>`;
}
