import { cardLanguage, cardStyles } from "./presentation";
import { signInCopy } from "./sign-in-copy";

/** hostScript supplies the trusted browser adapter. */
export function renderSignInCard(hostScript: string): string {
  return `
<style>
${cardStyles}
.sign-in { max-width: 520px; }
label { display: block; margin-block: 12px 4px; font-weight: 600; }
input { width: 100%; }
#code { max-width: 16rem; font-variant-numeric: tabular-nums; letter-spacing: .13em; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-block-start: 16px; }
.privacy { font-size: var(--font-text-xs-size, 12px); margin-block-start: 10px; }
#resume { margin-block-start: 12px; }
</style>
<section class="sign-in" id="sign-in" aria-labelledby="title">
  <h2 id="title">Connect your Meuhedet account</h2>
  <p id="intro">Enter your details to receive an SMS sign-in code.</p>
  <form id="form" hidden>
    <div id="fields"></div>
    <div class="actions"><button id="submit" class="primary" type="submit">Send SMS code</button><button id="cancel" type="button">Cancel</button><button id="forget" type="button" hidden>Use different details</button></div>
  </form>
  <button id="resume" class="primary" type="button" hidden>Continue my request</button>
  <p id="message" role="status" aria-live="polite">Connecting to the local client…</p>
  <p id="privacy" class="privacy secondary">Enter the code in this form. Sign-in expires after ten minutes.</p>
</section>
<script>
const form=document.getElementById('form'),fields=document.getElementById('fields'),submit=document.getElementById('submit'),cancel=document.getElementById('cancel'),message=document.getElementById('message'),forget=document.getElementById('forget');
${hostScript}
${cardLanguage}
const copy = ${JSON.stringify(signInCopy)};
const card = document.getElementById('sign-in');
const title = document.getElementById('title');
const intro = document.getElementById('intro');
let language, text = copy.en;
let flowId, viewId, step, resumeIntent, requireResumeIntent = false, hasSavedDetails = false, resumeAfterSignIn = false;
const resume = document.getElementById("resume");
const host = connectSignInCard(render);
function signInMessage(code) {
  if (code === 'SIGN_IN_IN_PROGRESS') return text.signInInProgress;
  if (code === 'OTP_REJECTED') return text.otpRejected;
  if (code === 'LOGIN_CHALLENGE_EXPIRED') return text.expired;
  if (code === 'SIGN_IN_FLOW_UNAVAILABLE') return text.wrongCard;
  if (code === 'PORTAL_SESSION_UNCONFIRMED') return text.unconfirmed;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,54}$/.test(code)
    ? text.failed + ' (' + code + ')' : text.failed;
}
function render(data, newRequest) {
  if (!data) return;
  if ((data.flowId && data.flowId !== flowId) || (newRequest && !data.flowId)) {
    flowId = data.flowId;
    viewId = data.viewId;
    resumeIntent = undefined;
    requireResumeIntent = false;
    resumeAfterSignIn = false;
    resume.disabled = false;
  }
  language = data.language || language;
  text = copy[selectCardLanguage(card, language, 'en')];
  step = data.state;
  resumeAfterSignIn = data.resumeRequest ?? resumeAfterSignIn;
  requireResumeIntent = data.requireResumeIntent ?? requireResumeIntent;
  resumeIntent = data.resumeIntent ?? resumeIntent;
  resume.hidden = step !== 'complete' || !host.resume || (requireResumeIntent && !resumeIntent) ||
    (!!host.finish && !resumeAfterSignIn);
  resume.textContent = text.resume;
  cancel.textContent = text.cancel;
  hasSavedDetails = !!data.hasSavedDetails;
  forget.hidden = data.savedProfileOnly || step !== 'credentials' || !hasSavedDetails;
  forget.textContent = text.forget;
  const privacy = document.getElementById('privacy');
  privacy.textContent = text.private;
  privacy.hidden = !['credentials', 'otp', 'working'].includes(step);
  intro.hidden = step === 'complete' && resume.hidden;
  message.textContent = data.error ? signInMessage(data.error.code) : '';
  form.hidden = !['credentials', 'otp'].includes(step);
  if (step === 'credentials') {
    title.textContent = text.title;
    intro.textContent = hasSavedDetails ? text.savedProfile : text.newProfile;
    fields.innerHTML = hasSavedDetails ? '' :
      '<label for="username">' + text.id + '</label><input dir="ltr" id="username" name="username" inputmode="numeric" pattern="[0-9]{5,9}" maxlength="9" autocomplete="off" required>' +
      '<label for="phone">' + text.phone + '</label><input dir="ltr" id="phone" name="mobilePhoneNumber" type="tel" pattern="05[0-9]{8}" maxlength="10" autocomplete="off" required>';
    submit.textContent = text.send;
  } else if (step === 'otp') {
    title.textContent = text.otpTitle;
    intro.textContent = text.otpHint;
    fields.innerHTML = '<label for="code">' + text.otp + '</label><input dir="ltr" id="code" name="code" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" autocomplete="one-time-code" aria-describedby="intro" required>';
    submit.textContent = resumeAfterSignIn && host.resume ? text.connectAndContinue : text.connect;
    document.getElementById('code').focus();
  } else {
    fields.replaceChildren();
    title.textContent = step === 'complete' ? text.complete : step === 'working' ? text.working : text.ended;
    intro.textContent = step === 'complete' ? text.continueHint : step === 'working' ? text.wait : text.reopen;
  }
}
async function action(name,data={}){if(!flowId)throw Error(text.reopen);return host.act({flowId,action:name,...data})}
async function recover(error, submittedFlow) {
  message.textContent = text.checking;
  let recovered;
  try {
    recovered = await action('state');
  } catch {
    message.textContent = text.failed + ' ' + text.reopen;
    return;
  }
  if (flowId !== submittedFlow) return;
  render(recovered);
  const state = recovered?.state;
  const bridgeCode = error.message?.match(/MCP -?[0-9]+/)?.[0];
  if (state === 'otp') message.textContent = [text.otpWaiting, bridgeCode].filter(Boolean).join(' ');
  else if (state === 'credentials') message.textContent = text.requestHere;
  else if (state === 'expired') message.textContent = text.expired;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!event.isTrusted || !flowId || submit.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  form.reset();
  submit.disabled = true;
  cancel.disabled = true;
  forget.disabled = true;
  const submittedStep = step;
  const submittedFlow = flowId;
  message.textContent = step === 'credentials' ? text.requesting : text.connecting;
  try {
    const next = await action(step === 'credentials' && hasSavedDetails ? 'saved' : step, data);
    if (flowId !== submittedFlow) return;
    render(next);
  } catch (error) {
    // Only query status after an uncertain response. Never replay a code or SMS request.
    if (flowId !== submittedFlow) return;
    await recover(error, submittedFlow);
  } finally {
    submit.disabled = false;
    cancel.disabled = false;
    forget.disabled = false;
  }
  if (flowId === submittedFlow && submittedStep === 'otp' && step === 'complete') {
    if (resumeAfterSignIn) await continueRequest();
    else if (host.finish) finish();
  }
});
cancel.addEventListener('click',async()=>{try{render(await action('cancel'))}catch{fields.replaceChildren();form.hidden=true;message.textContent=text.failed}});
forget.addEventListener('click',async()=>{forget.disabled=true;try{render(await action('forget'))}catch{message.textContent=text.failed}finally{forget.disabled=false}});
function finish() {
  resume.hidden = true;
  intro.hidden = true;
  if (host.finish) {
    message.textContent = "";
    host.finish(viewId);
  }
}
async function continueRequest() {
  if (step !== 'complete' || resume.hidden || resume.disabled || !host.resume || (requireResumeIntent && !resumeIntent)) return;
  resume.disabled = true;
  const submittedFlow = flowId;
  try {
    const followUp = resumeIntent?.tool === "meuhedet_list_profiles" ? text.profileLookupFollowUp
      : resumeIntent ? text.profileFollowUp + " " + resumeIntent.tool + " " + JSON.stringify(resumeIntent.args) : text.followUp;
    await host.resume(followUp);
    if (flowId !== submittedFlow) return;
    message.textContent = text.continued;
    finish();
  } catch {
    if (flowId !== submittedFlow) return;
    resume.disabled = false;
    message.textContent = text.manualContinue;
  }
}
resume.addEventListener('click', async event => { if (event.isTrusted) await continueRequest(); });
host.start(card).catch(()=>{message.textContent=text.failed});
</script>`;
}
