import { ReauthenticationRequired, UpstreamError } from "./errors";
import { safeClinical } from "./privacy";
import { type MeuhedetTransport, readCapped } from "./transport";

export async function readClinical(transport: MeuhedetTransport, url: URL, init: RequestInit = {}, ...collections: string[]): Promise<unknown> {
    if (!transport.hasSession) throw new ReauthenticationRequired();
    url.searchParams.set("uniq_param", String(Date.now()));
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries({
      accept: "application/json, text/plain, */*",
      "content-type": "application/json",
      locale: "he-IL",
      "x-node-id": "2327",
      "x-requested-with": "XMLHttpRequest",
      "x-platform": "1",
    })) if (!headers.has(key)) headers.set(key, value);
    const response = await transport.request(url, {
      ...init,
      method: init.method ?? "GET",
      headers,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpstreamError("HTTP_ERROR", response.status);
    }
    if (!response.headers.get("content-type")?.toLowerCase().includes("json")) {
      await response.body?.cancel().catch(() => undefined);
      await transport.clearSession();
      throw new ReauthenticationRequired(response.status);
    }
    const raw = await readCapped(response);
    let value: unknown;
    try { value = JSON.parse(raw); }
    catch { throw new UpstreamError("INVALID_JSON", response.status); }
    if (value === null || typeof value !== "object") throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    if ("Message" in value) throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    for (const collection of collections) {
      if (!Array.isArray((value as Record<string, unknown>)[collection]))
        throw new UpstreamError("UNEXPECTED_RESPONSE_SHAPE", response.status);
    }
    return safeClinical(value);
}
