import { useCallback, useEffect, useRef, useState } from "react";
import { compatibleVoice } from "../utils/appearance";
import { speechLocale } from "../utils/speechLanguage";
import { API_URL } from "../constants";
import { getAuthHeaders } from "../lib/supabase";

type SpeechRecognitionLike = {
  continuous: boolean; interimResults: boolean; lang: string;
  start: () => void; stop: () => void;
  onresult: ((event: any) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
};
type SpeechOptions = { autoDetect?: boolean; provider?: "browser" | "azure"; cloudVoice?: "female" | "male" };

function getSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function speechChunks(text: string, limit: number) {
  let remaining = text.replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#]/g, "").trim();
  const chunks: string[] = [];
  while (remaining.length > limit) {
    const segment = remaining.slice(0, limit);
    const sentence = Math.max(segment.lastIndexOf(". "), segment.lastIndexOf("! "), segment.lastIndexOf("? "), segment.lastIndexOf("\n"));
    const boundary = sentence > limit / 3 ? sentence + 1 : Math.max(segment.lastIndexOf(" "), 1);
    chunks.push(remaining.slice(0, boundary).trim());
    remaining = remaining.slice(boundary).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function useSpeech() {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [cloudSpeechAvailable, setCloudSpeechAvailable] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const playback = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const cloudRequest = useRef<AbortController | null>(null);
  const paused = useRef(false);
  const speechRecognitionSupported = Boolean(getSpeechRecognition());
  const speechSynthesisSupported = typeof window !== "undefined" && "speechSynthesis" in window;

  useEffect(() => {
    if (!speechSynthesisSupported) return;
    const refresh = () => setVoices(window.speechSynthesis.getVoices());
    refresh();
    window.speechSynthesis.addEventListener("voiceschanged", refresh);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", refresh);
  }, [speechSynthesisSupported]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(API_URL + "/api/health", { signal: controller.signal }).then((r) => r.json())
      .then((data) => setCloudSpeechAvailable(data.cloudSpeechAvailable === true)).catch(() => {});
    return () => controller.abort();
  }, []);

  const startListening = useCallback((language = "") => {
    const Recognition = getSpeechRecognition();
    if (!Recognition) return;
    recognitionRef.current?.stop();
    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = language || navigator.language || "en-US";
    recognition.onresult = (event: any) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
      setTranscript(text);
    };
    const finish = () => { if (recognitionRef.current === recognition) { recognitionRef.current = null; setIsListening(false); } };
    recognition.onend = finish;
    recognition.onerror = finish;
    recognitionRef.current = recognition;
    setTranscript("");
    try { recognition.start(); setIsListening(true); } catch { finish(); }
  }, []);

  const stopListening = useCallback(() => { recognitionRef.current?.stop(); setIsListening(false); }, []);
  const stopSpeaking = useCallback(() => {
    playback.current += 1;
    cloudRequest.current?.abort();
    cloudRequest.current = null;
    if (audioRef.current) { audioRef.current.pause(); audioRef.current.src = ""; audioRef.current = null; }
    if (audioUrl.current) { URL.revokeObjectURL(audioUrl.current); audioUrl.current = null; }
    paused.current = false;
    if (speechSynthesisSupported) window.speechSynthesis.cancel();
    setIsSpeaking(false); setIsPaused(false);
  }, [speechSynthesisSupported]);

  const speak = useCallback((text: string, rate = 1, voiceURI = "", language = "", options: SpeechOptions = {}) => {
    stopSpeaking();
    setSpeechError(null);
    const id = playback.current;
    const locale = speechLocale(text, language, options.autoDetect ?? false);
    const isAlbanian = locale.toLowerCase().startsWith("sq");
    const isEnglish = locale.toLowerCase().startsWith("en");
    if (options.provider === "azure" && !cloudSpeechAvailable) { setSpeechError("Azure Speech is not configured on the backend."); return; }
    if (options.provider === "azure" && cloudSpeechAvailable && (isAlbanian || isEnglish)) {
      const chunks = speechChunks(text, 2500);
      const controller = new AbortController();
      cloudRequest.current = controller;
      const playNext = async (index: number): Promise<void> => {
        if (id !== playback.current) return;
        if (index >= chunks.length) { setIsSpeaking(false); setIsPaused(false); return; }
        try {
          const response = await fetch(API_URL + "/api/speech", {
            method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
            body: JSON.stringify({ text: chunks[index], language: isAlbanian ? "sq-AL" : "en-US", voice: options.cloudVoice, rate }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("Speech service unavailable");
          const blob = await response.blob();
          if (id !== playback.current) return;
          const url = URL.createObjectURL(blob);
          audioUrl.current = url;
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => {
            URL.revokeObjectURL(url);
            if (audioUrl.current === url) audioUrl.current = null;
            if (id === playback.current) void playNext(index + 1);
          };
          audio.onerror = () => { if (id === playback.current) { setIsSpeaking(false); setSpeechError("Audio playback failed."); } };
          await audio.play();
        } catch {
          if (id === playback.current) { setIsSpeaking(false); setSpeechError("Azure Speech could not read this reply. Check the service configuration or choose browser voices."); }
        }
      };
      if (chunks.length) { setIsSpeaking(true); void playNext(0); }
      return;
    }
    if (!speechSynthesisSupported) { setSpeechError("Browser speech is unavailable on this device."); return; }
    const available = window.speechSynthesis.getVoices();
    const selected = compatibleVoice(available, locale, voiceURI);
    if (isAlbanian && !selected) {
      setSpeechError("No Albanian browser voice is installed. Choose Azure Speech in settings if configured.");
      return;
    }
    const chunks = speechChunks(text, 180);
    const next = (index: number) => {
      if (id !== playback.current) return;
      if (index >= chunks.length) { setIsSpeaking(false); setIsPaused(false); paused.current = false; return; }
      const utterance = new SpeechSynthesisUtterance(chunks[index]);
      utterance.rate = Math.max(0.5, Math.min(1.5, rate));
      if (selected) utterance.voice = selected;
      utterance.lang = selected?.lang || locale;
      utterance.onstart = () => { if (id === playback.current) setIsSpeaking(true); };
      utterance.onend = () => { if (id === playback.current) next(index + 1); };
      utterance.onerror = () => { if (id === playback.current) { setIsSpeaking(false); setIsPaused(false); paused.current = false; setSpeechError("Browser speech playback failed."); } };
      window.speechSynthesis.speak(utterance);
    };
    if (chunks.length) { window.speechSynthesis.resume(); setIsSpeaking(true); next(0); }
  }, [speechSynthesisSupported, cloudSpeechAvailable, stopSpeaking]);

  const pauseSpeaking = useCallback(() => {
    if (!isSpeaking) return;
    if (audioRef.current) audioRef.current.pause();
    else if (speechSynthesisSupported) window.speechSynthesis.pause();
    paused.current = true; setIsPaused(true);
  }, [speechSynthesisSupported, isSpeaking]);

  const resumeSpeaking = useCallback(() => {
    if (!paused.current) return;
    if (audioRef.current) void audioRef.current.play().catch(() => setSpeechError("Audio playback failed."));
    else if (speechSynthesisSupported) window.speechSynthesis.resume();
    paused.current = false; setIsPaused(false);
  }, [speechSynthesisSupported]);

  useEffect(() => () => {
    playback.current += 1;
    cloudRequest.current?.abort();
    audioRef.current?.pause();
    if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    recognitionRef.current?.stop();
    if (speechSynthesisSupported) window.speechSynthesis.cancel();
  }, [speechSynthesisSupported]);

  return { speechRecognitionSupported, speechSynthesisSupported, cloudSpeechAvailable, speechError, voices,
    isListening, isSpeaking, isPaused, transcript, setTranscript, startListening, stopListening,
    speak, stopSpeaking, pauseSpeaking, resumeSpeaking };
}
