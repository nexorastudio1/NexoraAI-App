import "dotenv/config";
import { writeFile } from "node:fs/promises";
import { getConfiguredProviders, generateImage, openProviderStream } from "../providers.js";

const env = { ...process.env, AI_PROVIDER_ORDER: "cloudflare", AI_IMAGE_PROVIDER_ORDER: "cloudflare" };
const provider = getConfiguredProviders(env)[0];
if (!provider) {
  console.error("Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN to backend/.env first.");
  process.exitCode = 1;
} else {
  try {
    const messages = [];
    for (const question of ["Name a planet with rings.", "What is its largest moon?", "Summarize our discussion in one sentence."]) {
      messages.push({ role: "user", content: question, attachments: [] });
      const stream = await openProviderStream(provider, { messages, mode: "friendly", memories: [] }, { env, signal: AbortSignal.timeout(60_000) });
      let answer = "";
      for await (const delta of stream.deltas) answer += delta;
      if (!answer.trim()) throw new Error("The text model returned an empty response.");
      messages.push({ role: "assistant", content: answer, attachments: [] });
      console.log(`Text turn ${messages.length / 2} completed.`);
    }
    if (process.argv.includes("--image")) {
      const image = await generateImage("A watercolor landscape of mountains at sunrise", { env, signal: AbortSignal.timeout(120_000) });
      const filename = `cloudflare-smoke.${image.mimeType === "image/png" ? "png" : "jpg"}`;
      await writeFile(filename, Buffer.from(image.data, "base64"), { flag: "wx" });
      console.log(`Image saved to ${filename}.`);
    }
  } catch (error) {
    console.error(`Cloudflare check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
