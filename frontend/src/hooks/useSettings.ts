import { useEffect } from "react";
import { ACCENT_COLORS, DEFAULT_SETTINGS } from "../constants";
import type { Settings } from "../types";
import { FONT_STACKS } from "../utils/appearance";
import { loadFont } from "../fonts";
import { useWorkspaceSlice } from "../workspace/WorkspaceProvider";

export function useSettings() {
  const [settings, setSettings] = useWorkspaceSlice("settings");

  useEffect(() => {
    void loadFont(settings.interfaceFont);
    void loadFont(settings.chatFont);
    const root = document.documentElement;
    root.style.setProperty("--text-size", `${Math.max(13, Math.min(22, Number(settings.textSizePx) || 16))}px`);
    root.style.setProperty("--interface-font", FONT_STACKS[settings.interfaceFont] || FONT_STACKS.inter);
    root.style.setProperty("--chat-font", FONT_STACKS[settings.chatFont] || FONT_STACKS.inter);
  }, [settings.textSizePx, settings.interfaceFont, settings.chatFont]);

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const applyTheme = () => {
      const useLight = settings.theme === "light" || (settings.theme === "system" && media.matches);
      root.classList.toggle("light", useLight);
      root.dataset.themeMode = settings.theme;
    };
    applyTheme();
    if (settings.theme !== "system") return;
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [settings.theme]);

  // Backfill any settings keys added in a later version of the app (e.g. an
  // existing user's saved settings predate accentColor/passcode) so the rest
  // of the app can always assume every field is present.
  useEffect(() => {
    setSettings((prev) => ({
      ...DEFAULT_SETTINGS,
      ...prev,
      passcode: { ...DEFAULT_SETTINGS.passcode, ...(prev.passcode || {}) },
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const preset = ACCENT_COLORS.find((c) => c.id === settings.accentColor) || ACCENT_COLORS[0];
    const root = document.documentElement;
    root.style.setProperty("--accent-base", preset.base);
    root.style.setProperty("--accent-soft", preset.soft);
    root.style.setProperty("--accent-dim", preset.dim);
    root.style.setProperty("--accent-on", preset.on);
    root.style.setProperty("--accent-from", preset.from);
    root.style.setProperty("--accent-to", preset.to);
  }, [settings.accentColor]);

  const updateSettings = (partial: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
  };

  return { settings, updateSettings };
}
