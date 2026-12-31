import type { FontFamily } from "./types";

const loaders: Record<FontFamily, () => Promise<unknown>> = {
  arial: async () => {},
  "inter": () => import("./fonts/inter.css"),
  "roboto": () => import("./fonts/roboto.css"),
  "open-sans": () => import("./fonts/open-sans.css"),
  "poppins": () => import("./fonts/poppins.css"),
  "montserrat": () => import("./fonts/montserrat.css"),
  "lato": () => import("./fonts/lato.css"),
  "nunito": () => import("./fonts/nunito.css"),
  "plus-jakarta-sans": () => import("./fonts/plus-jakarta-sans.css"),
  "dm-sans": () => import("./fonts/dm-sans.css"),
  "space-grotesk": () => import("./fonts/space-grotesk.css"),
};
const loaded = new Map<FontFamily, Promise<unknown>>();
export function loadFont(font: FontFamily) {
  if (!loaded.has(font)) loaded.set(font, (loaders[font] || loaders.inter)().catch(() => { loaded.delete(font); }));
  return loaded.get(font);
}
