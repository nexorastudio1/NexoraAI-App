import "dotenv/config";
import { GoogleGenAI } from "@google/genai";
import { setTimeout as delay } from "node:timers/promises";
import { openProviderStream } from "../providers.js";

function samplePdf() {
  const stream = "BT /F1 12 Tf 40 100 Td (Nexora sample document) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (i + 1) + " 0 obj\n" + objects[i] + "\nendobj\n";
  }
  const xref = Buffer.byteLength(pdf);
  pdf += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  pdf += "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(pdf);
}

const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
const key = process.env.GEMINI_API_KEY?.trim();
if (!key || key === "your-gemini-api-key-here") {
  console.error("GEMINI_API_KEY is not configured in backend/.env.");
  process.exitCode = 1;
} else {
  const client = new GoogleGenAI({ apiKey: key, apiVersion: "v1beta",
    httpOptions: { timeout: 20000, retryOptions: { attempts: 1 } } });
  const provider = { name: "gemini", key, model };
  const messages = [];
  async function runTurn(label, content, attachments = []) {
    messages.push({ role: "user", content, attachments });
    for (let attempt = 0; ; attempt++) {
      let answer = "";
      try {
        const stream = await openProviderStream(provider, { messages, mode: "friendly", memories: [] },
          { signal: AbortSignal.timeout(180000) });
        for await (const delta of stream.deltas) answer += delta;
        if (!answer.trim()) throw new Error("Empty response");
        messages.push({ role: "assistant", content: answer, attachments: [] });
        console.log(label + " passed (" + answer.length + " characters).");
        return;
      } catch (error) {
        if (answer || !error.retryable || attempt >= 2 || error.retryAfterMs > 5000) throw error;
        const wait = Math.max(1000 * 2 ** attempt, error.retryAfterMs || 0);
        console.log(label + " temporarily unavailable (HTTP " + error.status + "), retrying.");
        await delay(wait);
      }
    }
  }
  try {
    await client.models.get({ model });
    console.log("Model metadata available for " + model + ".");
    if (process.argv.includes("--probe")) {
      const result = await client.interactions.create({ model, input: "Reply with the word ready.", store: false },
        { retries: { strategy: "none" }, timeout_ms: 30000 });
      if (!result.output_text?.trim() && !result.steps?.some((step) => step.type === "model_output")) throw new Error("Empty response");
      console.log("Minimal non-streaming generation passed.");
    } else {
      await runTurn("Streaming conversation", "Reply with the word ready.");
    }
    if (process.argv.includes("--full")) {
      await runTurn("Follow-up conversation", "What word did you just reply with?");
      await runTurn("Long response", "Write a detailed 1200-word guide to growing a vegetable garden.");
      const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=", "base64");
      await runTurn("Image attachment", "Describe the attached image briefly.", [{ name: "sample.png", mimeType: "image/png", buffer: image }]);
      const pdf = { name: "sample.pdf", mimeType: "application/pdf", buffer: samplePdf() };
      try {
        await runTurn("PDF upload", "Summarize the attached document.", [pdf]);
      } finally {
        if (pdf.geminiUri) {
          const name = new URL(pdf.geminiUri).pathname.split("/").slice(-2).join("/");
          try { await client.files.delete({ name }); }
          catch { console.warn("The synthetic PDF could not be removed from Gemini Files."); }
        }
      }
    }
  } catch (error) {
    const status = Number(error?.status || error?.statusCode) || "network/timeout";
    const detail = error?.name === "ProviderError" ? " " + error.message : "";
    console.error("Gemini check failed for " + model + " (status " + status + ")." + detail + " No alternate model was used.");
    process.exitCode = 1;
  }
}
