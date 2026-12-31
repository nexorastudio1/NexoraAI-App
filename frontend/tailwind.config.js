/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        display: ["var(--interface-font, Inter)", "sans-serif"],
        brand: ["'Montserrat'", "sans-serif"],
        body: ["var(--interface-font, Inter)", "sans-serif"],
      },
      colors: {
        base: {
          50: "rgb(var(--text-primary) / <alpha-value>)",
          900: "var(--app-bg)",
          950: "var(--sidebar-bg)",
        },
        surface: {
          DEFAULT: "var(--surface-color)",
          light: "var(--surface-light)",
          lighter: "var(--surface-lighter)",
        },
        // Values come from CSS variables (set in index.css, overridden at
        // runtime by the accent color picker in the Profile page) so the
        // whole app re-themes without a rebuild. The hex fallbacks match
        // the default "Ember" preset.
        onaccent: "var(--accent-on, #ffffff)",
        ember: {
          DEFAULT: "var(--accent-base, #4f6df5)",
          soft: "var(--accent-soft, #7b8cff)",
          dim: "var(--accent-dim, #3b4fd6)",
        },
        violet: {
          DEFAULT: "#8b7fff",
          soft: "#a89dff",
        },
      },
      boxShadow: {
        glow: "0 0 0 1px color-mix(in srgb, var(--accent-base) 20%, transparent), 0 8px 26px -10px color-mix(in srgb, var(--accent-base) 55%, transparent)",
        card: "0 12px 36px -16px rgba(0,0,0,0.58)",
      },
      keyframes: {
        "fade-in-up": {
          "0%": { opacity: 0, transform: "translateY(8px)" },
          "100%": { opacity: 1, transform: "translateY(0)" },
        },
        "pulse-dot": {
          "0%, 80%, 100%": { transform: "scale(0.6)", opacity: 0.4 },
          "40%": { transform: "scale(1)", opacity: 1 },
        },
      },
      animation: {
        "fade-in-up": "fade-in-up 0.25s ease-out",
        "pulse-dot": "pulse-dot 1.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
