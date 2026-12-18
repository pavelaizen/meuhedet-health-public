import { chatGptDescription, chatGptTemplate, chatGptWidget } from "./chatgpt-host";
import * as z from "zod/v4";

export const cardLanguageInput = z.enum(["en", "ru", "he"]).optional()
  .describe("Language of the current conversation (English, Russian, or Hebrew). Omit for the ChatGPT interface language.");

export function cardToolMetadata(uri: string) {
  return { ui: { resourceUri: uri }, ...chatGptTemplate(uri) };
}

export function cardResourceMetadata(description?: string) {
  return { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
    ...(description ? chatGptDescription(description) : {}) };
}

/** Embedded in the sandboxed resource so neither card needs external scripts. */
export const cardBridge = `
${chatGptWidget}
const appliedCardVariables = new Set();
function applyCardHostContext(context) {
  const root = document.documentElement;
  if (!root || !context) return;
  if ((context.theme === "light" || context.theme === "dark") && root.style.colorScheme !== context.theme) {
    for (const key of appliedCardVariables) root.style.removeProperty(key);
    appliedCardVariables.clear();
    root.style.colorScheme = context.theme;
  }
  if (typeof context.locale === "string") root.lang = context.locale;
  for (const [key, value] of Object.entries(context.styles?.variables ?? {})) {
    if (/^--(?:color-|font-|border-radius-)/.test(key) && typeof value === "string") {
      root.style.setProperty(key, value);
      appliedCardVariables.add(key);
    }
  }
}
function connectCard({ render, teardown, timeoutMs, timeoutMessage, failureMessage }) {
  let nextId = 0, origin = "*";
  const pending = new Map();
  function send(data) {
    window.parent.postMessage({ jsonrpc: "2.0", ...data }, origin);
  }
  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(timeoutMessage)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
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
      if (data.error) {
        const code = Number.isInteger(data.error.code) ? " (MCP " + data.error.code + ")" : "";
        entry.reject(new Error(failureMessage + code));
      } else entry.resolve(data.result);
    } else if (data.method === "ui/notifications/tool-result") {
      render(data.params);
    } else if (data.method === "ui/notifications/host-context-changed") {
      applyCardHostContext(data.params);
    } else if (data.method === "ui/resource-teardown" && teardown) {
      teardown();
      send({ id: data.id, result: {} });
    }
  });
  async function initialize(name, version) {
    const result = await request("ui/initialize", { appInfo: { name, version },
      appCapabilities: {}, protocolVersion: "2026-01-26" });
    applyCardHostContext({ theme: window.openai?.theme, locale: window.openai?.locale, ...result?.hostContext });
    send({ method: "ui/notifications/initialized" });
    return result;
  }
  function observeSize(element) {
    new ResizeObserver(() => send({ method: "ui/notifications/size-changed",
      params: { height: element.offsetHeight } })).observe(element);
  }
  return { request, initialize, observeSize, requestTeardown: () => send({ method: "ui/notifications/request-teardown" }) };
}
`;
