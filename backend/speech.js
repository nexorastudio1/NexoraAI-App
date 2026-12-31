// Optional Azure Speech synthesis for Albanian and English.
export function azureSpeechConfigured(env = process.env) {
  return Boolean(env.AZURE_SPEECH_KEY?.trim() && env.AZURE_SPEECH_REGION?.trim());
}

function xmlText(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export async function synthesizeSpeech({ text, language, voice, rate }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!azureSpeechConfigured(env)) throw Object.assign(new Error("Azure Speech is not configured."), { status: 503 });
  const region = env.AZURE_SPEECH_REGION.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(region)) throw Object.assign(new Error("Azure Speech region is invalid."), { status: 503 });
  if (typeof text !== "string" || !text.trim() || text.length > 3000) throw Object.assign(new Error("Speech text must contain 1–3,000 characters."), { status: 400 });
  const locale = language === "sq-AL" ? "sq-AL" : "en-US";
  const voiceName = locale === "sq-AL"
    ? voice === "male" ? "sq-AL-IlirNeural" : "sq-AL-AnilaNeural"
    : voice === "male" ? "en-US-GuyNeural" : "en-US-JennyNeural";
  const percent = Math.round((Math.max(0.5, Math.min(1.5, Number(rate) || 1)) - 1) * 100);
  const ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' + locale + '"><voice name="' + voiceName + '"><prosody rate="' + (percent >= 0 ? "+" : "") + percent + '%">' + xmlText(text) + "</prosody></voice></speak>";
  const response = await fetchImpl("https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1", {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY.trim(), "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3", "User-Agent": "NexoraAI" },
    body: ssml, signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Object.assign(new Error("Azure Speech could not synthesize this reply."), { status: 502 });
  return Buffer.from(await response.arrayBuffer());
}
