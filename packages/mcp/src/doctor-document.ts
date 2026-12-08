import { execFile } from "node:child_process";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { UpstreamError, type MeuhedetClient } from "@meuhedet/core";

function convert(program: string, args: string[], bytes: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { encoding: "buffer", timeout: 10_000, killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH, LC_ALL: "C" } }, (err, stdout) => {
      if (err) reject(new UpstreamError(err.code === "ENOENT" ? "PDF_READER_UNAVAILABLE" : "DOCUMENT_CONVERSION_FAILED"));
      else resolve(stdout);
    });
    child.stdin?.on("error", () => { /* execFile reports converter errors through its callback. */ });
    child.stdin?.end(bytes);
  });
}

export async function readDocumentPage(file: Awaited<ReturnType<MeuhedetClient["doctorDocument"]>>,
  page: number, view: "auto" | "image"): Promise<CallToolResult> {
  let pages = 1;
  let image: Buffer = file.bytes;
  let mimeType = file.mime;
  if (mimeType === "application/pdf") {
    const info = await convert("pdfinfo", ["-"], file.bytes);
    pages = Number(/^Pages:\s+(\d+)\s*$/m.exec(info.toString())?.[1]);
    if (!Number.isSafeInteger(pages) || pages < 1) throw new UpstreamError("DOCUMENT_CONVERSION_FAILED");
    if (page > pages) throw new UpstreamError("DOCUMENT_PAGE_OUT_OF_RANGE");
    const range = ["-f", String(page), "-l", String(page)];
    if (view === "auto") {
      const raw = await convert("pdftotext", [...range, "-enc", "UTF-8", "-layout", "-", "-"], file.bytes);
      const text = raw.toString().trim();
      if (text && text.length <= 50_000) {
        const result = { name: file.name, page, pages, text };
        return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
      }
    }
    image = await convert("pdftocairo", ["-png", "-singlefile", ...range, "-scale-to", "1600", "-", "-"], file.bytes);
    mimeType = "image/png";
  } else if (page !== 1) throw new UpstreamError("DOCUMENT_PAGE_OUT_OF_RANGE");
  const result = { name: file.name, page, pages };
  return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) },
    { type: "image", mimeType, data: image.toString("base64") }] };
}
