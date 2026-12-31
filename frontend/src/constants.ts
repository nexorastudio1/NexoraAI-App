import type { BuddyMode } from "./types";

export const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:3001" : window.location.origin);
export const LOCAL_DEMO_MODE = import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === "true";

export const MODES: { id: BuddyMode; label: string; emoji: string; description: string }[] = [
  { id: "friendly", label: "Assistant", emoji: "✦", description: "A helpful everyday assistant" },
  { id: "coding", label: "Coding", emoji: "💻", description: "Pair-programming buddy" },
  { id: "study", label: "Study", emoji: "🎓", description: "Patient tutor mode" },
  { id: "creative", label: "Creative", emoji: "💡", description: "Ideas & brainstorming" },
];

export const EXAMPLE_PROMPTS = [
  "Help me learn C#",
  "Build my website",
  "Give me some ideas",
  "Explain a complex idea simply",
];

export const DEFAULT_SETTINGS = {
  theme: "dark" as const,
  fontSize: "md" as const,
  textSizePx: 16,
  interfaceFont: "inter" as const,
  chatFont: "inter" as const,
  personality: "friendly",
  voiceInputEnabled: true,
  voiceOutputEnabled: false,
  voiceRate: 1,
  voiceURI: "",
  voiceLanguage: "",
  voiceAutoDetect: true,
  voiceProvider: "browser" as const,
  cloudVoice: "female" as const,
  displayName: "",
  accentColor: "nexora",
  passcode: { enabled: false, hash: null },
};

// Presets the app color picker offers. Each maps to CSS variables that
// tailwind.config.js points the "ember" color family at, so picking one
// re-themes every accent-colored button, bubble, and highlight in the app.
export const ACCENT_COLORS: {
  id: string;
  label: string;
  base: string;
  dim: string;
  soft: string;
  from: string; // gradient start
  to: string; // gradient end
  on: string; // text color used on top of the accent
}[] = [
  // Matches the Nexora Studio logo: cyan-blue -> indigo -> violet
  { id: "nexora", label: "Nexora", base: "#4f6df5", dim: "#3b4fd6", soft: "#7b8cff", from: "#5bc8fa", to: "#a24ff0", on: "#ffffff" },
  { id: "ember", label: "Ember", base: "#ff9f5a", dim: "#e8894a", soft: "#ffb27a", from: "#ffb27a", to: "#e8894a", on: "#000000" },
  { id: "violet", label: "Violet", base: "#8b7fff", dim: "#7266e0", soft: "#a89dff", from: "#a89dff", to: "#7266e0", on: "#000000" },
  { id: "teal", label: "Teal", base: "#2dd4a7", dim: "#20a883", soft: "#5ee0bd", from: "#5ee0bd", to: "#20a883", on: "#000000" },
  { id: "rose", label: "Rose", base: "#ff6f91", dim: "#e5557a", soft: "#ff98b0", from: "#ff98b0", to: "#e5557a", on: "#000000" },
  { id: "sky", label: "Sky", base: "#4fb2ff", dim: "#3690e0", soft: "#7ec6ff", from: "#7ec6ff", to: "#3690e0", on: "#000000" },
];
