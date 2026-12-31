import test from "node:test";
import assert from "node:assert/strict";
import { synthesizeSpeech, azureSpeechConfigured } from "../speech.js";
import { buildSystemPrompt } from "../systemPrompt.js";

test("creator identity is included in every assistant mode", () => {
  for (const mode of ["friendly", "coding", "study", "creative"]) {
    const prompt = buildSystemPrompt(mode, [], "Alex");
    assert.match(prompt, /Lonik Zharnjani/);
    assert.match(prompt, /Lonik Zharnjani është programuesi që më krijoi/);
  }
});

test("speech synthesis selects Albanian and English neural voices", async () => {
  const env = { AZURE_SPEECH_KEY: "test", AZURE_SPEECH_REGION: "westeurope" };
  assert.equal(azureSpeechConfigured(env), true);
  for (const [language, voice, name] of [["sq-AL", "female", "sq-AL-AnilaNeural"], ["en-US", "male", "en-US-GuyNeural"]]) {
    let request;
    const result = await synthesizeSpeech({ text: "Hello & welcome", language, voice, rate: 1.2 }, {
      env, fetchImpl: async (url, options) => { request = { url, options }; return new Response(Buffer.from("audio")); },
    });
    assert.equal(result.toString(), "audio");
    assert.match(request.options.body, new RegExp(name));
    assert.match(request.options.body, /Hello &amp; welcome/);
    assert.match(request.options.body, /\+20%/);
  }
});

test("unconfigured speech reports availability", async () => {
  assert.equal(azureSpeechConfigured({}), false);
  await assert.rejects(synthesizeSpeech({ text: "Hello" }, { env: {} }), { status: 503 });
});
