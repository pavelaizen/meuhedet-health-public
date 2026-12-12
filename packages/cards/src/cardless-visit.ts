import { cardLanguage, cardStyles } from "./presentation";

const copy = {
  en: {
    title: "Visit without a card", issue: "Get Meuhedet code", code: "Temporary Meuhedet code",
    opening: "Opening the card…", ready: "The code is for the signed-in member.",
    signIn: "Sign in to Meuhedet, then open a new card.", busy: "Requesting the code…",
    issued: "Show this code to your provider. It is valid until midnight in Israel.",
    unavailable: "The code is unavailable. Check your sign-in or try the Meuhedet app.",
    uncertain: "Check the Meuhedet app for the code before trying again.", failed: "Couldn't open the card.",
  },
  ru: {
    title: "Визит без карты", issue: "Получить код Meuhedet", code: "Временный код Meuhedet",
    opening: "Открываем карточку…", ready: "Код для владельца текущей сессии Meuhedet.",
    signIn: "Войди в Meuhedet и открой новую карточку.", busy: "Запрашиваем код у Meuhedet…",
    issued: "Покажи код врачу. Он действует до полуночи по времени Израиля.",
    unavailable: "Код недоступен. Проверь вход или воспользуйся приложением Meuhedet.",
    uncertain: "Проверь код в приложении Meuhedet перед повторной попыткой.", failed: "Не удалось открыть карточку.",
  },
  he: {
    title: "ביקור ללא כרטיס", issue: "קבלת קוד ממאוחדת", code: "קוד זמני של מאוחדת",
    opening: "הכרטיס נפתח…", ready: "הקוד מיועד לחשבון שמחובר כעת.",
    signIn: "יש להתחבר למאוחדת ולפתוח כרטיס חדש.", busy: "מבקשים קוד ממאוחדת…",
    issued: "יש להציג את הקוד במרפאה. הוא בתוקף עד חצות לפי שעון ישראל.",
    unavailable: "הקוד אינו זמין. יש לבדוק את החיבור או להשתמש באפליקציית מאוחדת.",
    uncertain: "יש לבדוק אם התקבל קוד באפליקציית מאוחדת לפני ניסיון נוסף.", failed: "לא ניתן לפתוח את הכרטיס.",
  },
};

export function renderCardlessVisit(hostScript: string): string {
  return `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  ${cardStyles}
  button { margin-block-start: 12px; }
  output { display: inline-block; margin-block-start: 12px; padding: 6px 14px;
    background: var(--card-surface); border-radius: var(--border-radius-md, 10px);
    font: 700 2rem var(--font-mono, monospace); letter-spacing: .12em; }
</style>
<section aria-labelledby="title" id="card">
  <h2 id="title">Визит без карты · ביקור ללא כרטיס</h2>
  <button id="issue" class="primary" type="button" disabled>Получить код Meuhedet</button>
  <output id="code" dir="ltr" aria-label="Временный код Meuhedet" hidden></output>
  <p id="status" role="status">Открываем карточку…</p>
</section>
<script>
${hostScript}
${cardLanguage}
const copy = ${JSON.stringify(copy)};
const card = document.getElementById('card');
const button = document.getElementById('issue');
const codeField = document.getElementById('code');
const status = document.getElementById('status');
const host = connectCardlessVisit(enable);
let token;
let text = copy.ru;
let requested = false;
function enable(result) {
  if (!result || requested) return;
  text = copy[selectCardLanguage(card, result._meta?.language, 'ru')];
  document.getElementById('title').textContent = text.title;
  const patientName = result._meta?.patientName;
  button.textContent = patientName ? text.issue + ' · ' + patientName : text.issue;
  codeField.setAttribute?.('aria-label', text.code);
  token = result._meta?.token;
  button.disabled = !token;
  status.textContent = token ? (patientName ?? text.ready) : text.signIn;
}
button.addEventListener('click', async event => {
  if (!event.isTrusted || !token || requested) return;
  requested = true;
  button.disabled = true;
  status.textContent = text.busy;
  try {
    const result = await host.issue(token);
    const code = result?._meta?.confirmationCode;
    if (!result?.isError && typeof code === 'string' && /^\\d{4}$/.test(code)) {
      codeField.textContent = code;
      codeField.hidden = false;
      button.hidden = true;
      status.textContent = text.issued;
    } else {
      status.textContent = text.unavailable;
    }
  } catch {
    status.textContent = text.uncertain;
  } finally {
    token = undefined;
  }
});
host.start(card).catch(() => {
  if (!token) status.textContent = text.failed;
});
</script>
</html>`;
}
