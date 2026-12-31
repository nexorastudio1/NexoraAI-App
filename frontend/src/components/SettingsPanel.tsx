import type { ReactNode } from "react";
import type { FontFamily, Settings } from "../types";
import { compatibleVoice, FONT_OPTIONS, FONT_STACKS, languageLabel } from "../utils/appearance";

interface Props {
  settings: Settings;
  onUpdate: (partial: Partial<Settings>) => void;
  onClearMemories: () => void;
  onClearHistory: () => void;
  voiceInputSupported: boolean;
  voiceOutputSupported: boolean;
  voices: SpeechSynthesisVoice[];
  cloudSpeechAvailable: boolean;
  speechError: string | null;
  onPreviewVoice: (voiceURI: string, language: string) => void;
  speechControls?: ReactNode;
  hasLegacyData: boolean;
  onImportLegacyData: () => void;
  onOpenProfile?: () => void;
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <section className="settings-card">
    <div className="settings-card-heading"><div><h2>{title}</h2><p>{description}</p></div></div>
    <div className="settings-card-body">{children}</div>
  </section>;
}

function Row({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return <div className="settings-row"><div className="min-w-0"><div className="text-sm font-medium text-base-50">{label}</div>
    {description && <p className="mt-1 text-xs leading-5 text-base-50/55">{description}</p>}</div>
    <div className="settings-control">{children}</div></div>;
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <label className="settings-toggle"><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /><span aria-hidden="true" /></label>;
}

const SIZES = [{ label: "Small", px: 14 }, { label: "Medium", px: 16 }, { label: "Large", px: 18 }, { label: "Extra Large", px: 20 }];

function FontPicker({ label, value, onChange }: { label: string; value: FontFamily; onChange: (font: FontFamily) => void }) {
  return <div className="settings-field">
    <label className="field-label">{label}
      <select className="settings-select" value={value} onChange={(event) => onChange(event.target.value as FontFamily)}>
        {FONT_OPTIONS.map((font) => <option key={font.id} value={font.id}>{font.label}</option>)}
      </select>
    </label>
    <div className="font-preview" style={{ fontFamily: FONT_STACKS[value] || FONT_STACKS.inter }}>The quick brown fox jumps over the lazy dog.</div>
  </div>;
}

export function SettingsPanel({ settings, onUpdate, onClearMemories, onClearHistory, voiceInputSupported,
  voiceOutputSupported, voices, cloudSpeechAvailable, speechError, onPreviewVoice, speechControls, hasLegacyData, onImportLegacyData, onOpenProfile }: Props) {
  const languages = [...new Set(voices.map((voice) => voice.lang).filter(Boolean))]
    .sort((a, b) => languageLabel(a).localeCompare(languageLabel(b)));
  const language = settings.voiceLanguage || voices.find((voice) => voice.voiceURI === settings.voiceURI)?.lang || "";
  const languageVoices = language ? voices.filter((voice) => voice.lang.toLowerCase() === language.toLowerCase()) : voices;
  const activeVoice = language ? compatibleVoice(languageVoices, language, settings.voiceURI)?.voiceURI || "" : settings.voiceURI;
  const hasAlbanian = languages.some((locale) => /^sq(?:[-_]|$)/i.test(locale));
  const unavailableLanguage = Boolean(language && !languages.includes(language) && voices.length);

  return <div className="settings-page">
    <header className="settings-intro"><p className="eyebrow">NEXORA WORKSPACE</p><h1>Settings</h1>
      <p>Personalize your workspace, reading experience, and voice.</p></header>
    <div className="settings-grid">
      <Section title="Appearance" description="Set your theme and text size across Nexora.">
        <Row label="Theme"><div className="settings-segment" role="group" aria-label="Theme">
          {(["light", "dark", "system"] as const).map((theme) => <button key={theme} type="button" aria-pressed={settings.theme === theme} onClick={() => onUpdate({ theme })}>{theme}</button>)}
        </div></Row>
        <div className="settings-field"><span className="field-label">Text size</span>
          <div className="size-presets" role="group" aria-label="Text size presets">
            {SIZES.map(({ label, px }) => <button key={px} type="button" aria-pressed={settings.textSizePx === px}
              onClick={() => onUpdate({ textSizePx: px })}>{label}</button>)}
          </div>
          <label className="size-adjust">Precise size
            <input type="range" min="13" max="22" step="1" value={settings.textSizePx}
              onChange={(event) => onUpdate({ textSizePx: Number(event.target.value) })} />
            <output>{settings.textSizePx}px</output>
          </label>
        </div>
      </Section>
      <Section title="Font family" description="Preview and choose fonts for the interface and conversations.">
        <FontPicker label="Interface font" value={settings.interfaceFont} onChange={(interfaceFont) => onUpdate({ interfaceFont })} />
        <FontPicker label="Chat and AI responses" value={settings.chatFont} onChange={(chatFont) => onUpdate({ chatFont })} />
      </Section>
      <Section title="Voice settings" description="Choose how Nexora listens and reads replies aloud.">
        <Row label="Voice input" description={voiceInputSupported ? "Use the microphone to dictate messages." : "Voice input is unavailable in this browser."}>
          <Toggle label="Voice input" checked={settings.voiceInputEnabled} disabled={!voiceInputSupported} onChange={(voiceInputEnabled) => onUpdate({ voiceInputEnabled })} />
        </Row>
        <Row label="Spoken replies" description={voiceOutputSupported ? "Read new assistant replies aloud." : "Speech output is unavailable in this browser."}>
          <Toggle label="Spoken replies" checked={settings.voiceOutputEnabled} disabled={!voiceOutputSupported} onChange={(voiceOutputEnabled) => onUpdate({ voiceOutputEnabled })} />
        </Row>
        <div className="settings-field">
          <label className="field-label">Speech provider
            <select className="settings-select" value={settings.voiceProvider || "browser"} onChange={(event) => onUpdate({ voiceProvider: event.target.value as "browser" | "azure" })}>
              <option value="browser">Browser voices</option>
              <option value="azure" disabled={!cloudSpeechAvailable}>Azure Speech {cloudSpeechAvailable ? "" : "(not configured)"}</option>
            </select>
          </label>
          <Row label="Detect reply language" description="Automatically choose Albanian or English for spoken replies.">
            <Toggle label="Detect reply language" checked={settings.voiceAutoDetect !== false} onChange={(voiceAutoDetect) => onUpdate({ voiceAutoDetect })} />
          </Row>
          <label className="field-label">Voice language
            <select className="settings-select" disabled={!voiceOutputSupported} value={settings.voiceLanguage || ""}
              onChange={(event) => {
                const voiceLanguage = event.target.value;
                onUpdate({ voiceLanguage, voiceURI: voiceLanguage ? compatibleVoice(voices, voiceLanguage)?.voiceURI || "" : "" });
              }}>
              <option value="">System default</option>
              {(settings.voiceProvider === "azure" ? ["sq-AL", "en-US"] : [...new Set([...languages, ...(settings.voiceLanguage ? [settings.voiceLanguage] : [])])]).map((locale) => <option key={locale} value={locale}>{languageLabel(locale)}</option>)}
            </select>
          </label>
          {settings.voiceProvider === "azure" ? <label className="field-label">Azure voice
            <select className="settings-select" value={settings.cloudVoice || "female"} onChange={(event) => onUpdate({ cloudVoice: event.target.value as "female" | "male" })}>
              <option value="female">Female neural voice</option><option value="male">Male neural voice</option>
            </select>
          </label> : <label className="field-label">Voice selection
            <select className="settings-select" disabled={!voiceOutputSupported || !languageVoices.length} value={activeVoice || ""}
              onChange={(event) => { const voice = voices.find((item) => item.voiceURI === event.target.value); onUpdate({ voiceURI: event.target.value, voiceLanguage: voice?.lang || "" }); }}>
              <option value="">System default</option>
              {languageVoices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}
            </select>
          </label>}
          <p className="settings-note">{settings.voiceProvider === "azure"
            ? "Azure sends the text being read to Microsoft Speech and may incur usage charges."
            : hasAlbanian ? "An Albanian browser voice is available on this device." : "No Albanian browser voice is listed. Install one on your device or configure Azure Speech."}
            {unavailableLanguage && settings.voiceProvider === "browser" && " The saved browser language is unavailable on this device."}</p>
          <button type="button" className="settings-button self-start" disabled={!voiceOutputSupported} onClick={() => onPreviewVoice(activeVoice || "", settings.voiceLanguage || "en-US")}>Preview voice</button>
          {speechError && <p role="status" className="settings-note">{speechError}</p>}
          {speechControls}
        </div>
        <Row label="Speech rate"><div className="flex items-center gap-2"><input aria-label="Speech rate" type="range" min={0.5} max={1.5} step={0.1}
          value={settings.voiceRate} onChange={(event) => onUpdate({ voiceRate: Number(event.target.value) })} className="w-24 accent-ember" />
          <span className="text-xs">{settings.voiceRate.toFixed(1)}×</span></div></Row>
      </Section>
      {onOpenProfile && <Section title="Profile and personality" description="Manage your account and assistant preferences.">
        <Row label="Profile"><button type="button" onClick={onOpenProfile} className="settings-button">Open profile</button></Row>
      </Section>}
      <Section title="Chat and data" description="Manage your saved workspace content.">
        {hasLegacyData && <Row label="Import browser data"><button type="button" onClick={onImportLegacyData} className="settings-button">Review &amp; import</button></Row>}
        <Row label="Clear memories"><button type="button" className="settings-danger" onClick={() => confirm("Delete all memories? This can't be undone.") && onClearMemories()}>Clear</button></Row>
        <Row label="Delete all chat history"><button type="button" className="settings-danger" onClick={() => confirm("Delete all conversations? This can't be undone.") && onClearHistory()}>Delete all</button></Row>
      </Section>
    </div>
  </div>;
}
