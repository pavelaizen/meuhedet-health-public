const cardLabels = {
  reschedule: { title: "Подтверждение переноса в Meuhedet", button: "Подтвердить перенос",
    tokenKey: "rescheduleCardToken", busy: "Проверяем запись и отправляем перенос…",
    success: "Перенос подтверждён в календаре Meuhedet.", outcome: "rescheduled" },
  cancellation: { title: "Подтверждение отмены в Meuhedet", button: "Подтвердить отмену",
    tokenKey: "cancellationCardToken", busy: "Проверяем запись и отправляем отмену…",
    success: "Запись отменена в календаре Meuhedet.", outcome: "cancelled" },
  appointment: { title: "Подтверждение новой записи в Meuhedet", button: "Подтвердить запись",
    tokenKey: "bookingCardToken", busy: "Проверяем окно и отправляем запись…",
    success: "Новая запись подтверждена в календаре Meuhedet.", outcome: "booked" },
};

export function appointmentCard(action: keyof typeof cardLabels) {
  const labels = cardLabels[action];
  const uri = `ui://meuhedet/${action}-v3.html`;
  const v2Uri = `ui://meuhedet/${action}-v2.html`;
  const previousUri = `ui://meuhedet/${action}-v1.html`;
  const tool = `meuhedet_confirm_${action}_card`;
  const markup = `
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
  const pending = new Map();
  const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jerusalem" });
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
  const expired = "Срок подтверждения истёк. Запросите новое предложение.";
  const uncertain = "Операция не подтверждена. Проверьте записи в Meuhedet перед повторной попыткой.";
  let nextId = 0, proposal, used = false, expiryTimer, origin = "*";

  let calendarOffer, downloadable = false;
  const calendarPanel = document.getElementById("calendar");
  const chatButton = document.getElementById("calendar-chat");
  const fileButton = document.getElementById("calendar-file");
  const calendarStatus = document.getElementById("calendar-status");
  const copyText = document.getElementById("calendar-copy");

  function send(data) {
    window.parent.postMessage({ jsonrpc: "2.0", ...data }, origin);
  }

  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("Timeout")); }, 90000);
      pending.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }

  function saveOutcome(proposalId, state) {
    try { window.openai?.setWidgetState?.({ privateContent: { proposalId, state } }); }
    catch { /* The current view still displays the verified result. */ }
  }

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

  function render({ structuredContent: data, _meta } = {}) {
    const details = _meta?.appointmentCard ?? data;
    if (used || data?.confirmationMode !== "card" || !details?.review) return;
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
    const saved = window.openai?.widgetState?.privateContent;
    if (saved && saved.proposalId === details.proposalId && saved.state) {
      showOutcome(saved.state);
      return;
    }
    const approvalToken = _meta?.[labels.tokenKey];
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

  window.addEventListener("message", event => {
    if (event.source !== window.parent || event.data?.jsonrpc !== "2.0") return;
    if (origin !== "*" && event.origin !== origin) return;
    const data = event.data;
    const entry = pending.get(data.id);
    if (entry) {
      if (origin === "*" && event.origin && event.origin !== "null") origin = event.origin;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.error) entry.reject(new Error("Host request failed"));
      else entry.resolve(data.result);
    } else if (data.method === "ui/notifications/tool-result") {
      render(data.params);
    } else if (data.method === "ui/resource-teardown") {
      calendarOffer = undefined;
      calendarPanel.hidden = true;
      proposal = undefined;
      confirmButton.disabled = true;
      clearTimeout(expiryTimer);
      send({ id: data.id, result: {} });
    }
  });

  confirmButton.addEventListener("click", async event => {
    if (!event.isTrusted || !proposal || used) return;
    const args = proposal;
    proposal = undefined;
    used = true;
    clearTimeout(expiryTimer);
    confirmButton.disabled = true;
    statusText.textContent = labels.busy;
    saveOutcome(args.proposalId, "attempting");
    let state = "outcome_uncertain";
    try {
      const result = await request("tools/call", { name: "${tool}", arguments: args });
      const data = result?.structuredContent;
      if (data?.state === labels.outcome || data?.state === "old_appointment_observed") state = data.state;
      else if (["RESCHEDULE_PROPOSAL_EXPIRED", "CANCELLATION_PROPOSAL_EXPIRED", "BOOKING_PROPOSAL_EXPIRED"].includes(data?.error?.code))
        state = "expired";
    } catch {
      // A failed bridge response is not evidence that the write was rejected.
    }
    showOutcome(state);
    saveOutcome(args.proposalId, state);
    void request("ui/update-model-context", {
      content: [{ type: "text", text: "Meuhedet confirmation card: " + statusText.textContent }],
      structuredContent: { meuhedetConfirmationOutcome: state },
    }).catch(() => {});
  });

  chatButton.addEventListener("click", async event => {
    if (!event.isTrusted || calendarPanel.hidden || chatButton.disabled || !calendarOffer) return;
    chatButton.disabled = true;
    try {
      const answer = await request("ui/message", { role: "user", content: [{ type: "text", text: calendarOffer.prompt }] });
      if (answer?.isError) throw new Error("Message declined");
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
      const result = await request("ui/download-file", { contents: [{ type: "resource",
        resource: { uri: "file:///appointment.ics", mimeType: "text/calendar", text: calendarOffer.file } }] });
      if (result?.isError) throw new Error("Download declined");
      calendarStatus.textContent = "Откройте файл в своём календаре и сохраните событие.";
    } catch { calendarStatus.textContent = "Скачивание не удалось. Запросите добавление через чат."; }
    finally { fileButton.disabled = false; }
  });

  if (window.parent !== window) {
    request("ui/initialize", { appInfo: { name: "meuhedet-${action}", version: "1.0.0" },
      appCapabilities: {}, protocolVersion: "2026-01-26" }).then(result => {
      downloadable = !!result?.hostCapabilities?.downloadFile;
      fileButton.hidden = calendarPanel.hidden || !(downloadable && calendarOffer?.file);
      send({ method: "ui/notifications/initialized" });
      const saved = window.openai?.toolResponseMetadata?.mcp_tool_result;
      if (saved?.structuredContent && saved?._meta?.[labels.tokenKey]) render(saved);
      new ResizeObserver(() => send({ method: "ui/notifications/size-changed", params: { height: card.offsetHeight } })).observe(card);
    }).catch(() => {
      const saved = window.openai?.toolResponseMetadata?.mcp_tool_result;
      if (saved?.structuredContent?.confirmationMode === "card") {
        card.hidden = false;
        statusText.textContent = "Не удалось подключить карточку к чату.";
      }
    });
  }
</script>`;
  return { uri, v2Uri, previousUri, tool, markup, tokenKey: labels.tokenKey };
}
