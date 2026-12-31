import type { FontFamily } from "../types";

export const FONT_STACKS: Record<FontFamily, string> = {
  "inter": '"Inter", system-ui, sans-serif',
  "roboto": '"Roboto", system-ui, sans-serif',
  "arial": '"Arial", system-ui, sans-serif',
  "open-sans": '"Open Sans", system-ui, sans-serif',
  "poppins": '"Poppins", system-ui, sans-serif',
  "montserrat": '"Montserrat", system-ui, sans-serif',
  "lato": '"Lato", system-ui, sans-serif',
  "nunito": '"Nunito", system-ui, sans-serif',
  "plus-jakarta-sans": '"Plus Jakarta Sans", system-ui, sans-serif',
  "dm-sans": '"DM Sans", system-ui, sans-serif',
  "space-grotesk": '"Space Grotesk", system-ui, sans-serif',
};

export const FONT_OPTIONS: { id: FontFamily; label: string }[] = [
  { id: "inter", label: "Inter" },
  { id: "roboto", label: "Roboto" },
  { id: "arial", label: "Arial" },
  { id: "open-sans", label: "Open Sans" },
  { id: "poppins", label: "Poppins" },
  { id: "montserrat", label: "Montserrat" },
  { id: "lato", label: "Lato" },
  { id: "nunito", label: "Nunito" },
  { id: "plus-jakarta-sans", label: "Plus Jakarta Sans" },
  { id: "dm-sans", label: "DM Sans" },
  { id: "space-grotesk", label: "Space Grotesk" },
];

export function languageLabel(locale: string) {
  if (/^sq(?:[-_]|$)/i.test(locale)) return "Albanian (Shqip)";
  try {
    const language = new Intl.DisplayNames(["en"], { type: "language" }).of(locale);
    return language || locale;
  } catch { return locale; }
}

export function compatibleVoice(voices: SpeechSynthesisVoice[], language: string, uri = "") {
  const exact = voices.filter((voice) => voice.lang.toLowerCase().replace(/_/g, "-") === language.toLowerCase().replace(/_/g, "-"));
  const sameLanguage = voices.filter((voice) => voice.lang.split(/[-_]/)[0].toLowerCase() === language.split(/[-_]/)[0].toLowerCase());
  const matches = exact.length ? exact : sameLanguage;
  return matches.find((voice) => voice.voiceURI === uri) || matches.find((voice) => voice.default) || matches[0];
}

export function voicePreviewText(locale: string) {
  const samples: Record<string, string> = {
    sq: "Përshëndetje, ky është një shembull i zërit të zgjedhur në Nexora.",
    de: "Hallo, dies ist eine Vorschau deiner ausgewählten Stimme.",
    fr: "Bonjour, voici un aperçu de la voix sélectionnée.",
    es: "Hola, esta es una muestra de la voz seleccionada.",
    it: "Ciao, questa è un’anteprima della voce selezionata.",
    tr: "Merhaba, bu seçtiğiniz sesin bir örneğidir.",
    en: "Hello, this is a preview of your selected Nexora voice.",
  };
  return samples[locale.split(/[-_]/)[0].toLowerCase()] || "Hello, this is a preview of your selected Nexora voice.";
}
