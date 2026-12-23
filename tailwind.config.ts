import type { Config } from "tailwindcss";

/** The colors are CSS variables, which Tailwind can't fade on its own: without
 *  this, `bg-elev/95` and the like produce no CSS at all. */
const themed = (color: string) =>
  (({ opacityValue }: { opacityValue?: string | number }) =>
    opacityValue === undefined || String(opacityValue).startsWith("var(")
      ? color
      : `color-mix(in srgb, ${color} calc(${opacityValue} * 100%), transparent)`) as unknown as string;

const config: Config = {
  darkMode: ["selector", '[data-theme="dark"]'],
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: themed("var(--bg)"),
        elev: themed("var(--bg-elev)"),
        sunken: themed("var(--bg-sunken)"),
        stroke: themed("var(--border)"),
        "stroke-strong": themed("var(--border-strong)"),
        ink: themed("var(--text)"),
        muted: themed("var(--text-muted)"),
        faint: themed("var(--text-faint)"),
        accent: themed("var(--accent)"),
        "accent-soft": themed("var(--accent-soft)"),
        "on-accent": themed("var(--on-accent)"),
        ok: themed("var(--ok)"),
        warn: themed("var(--warn)"),
        danger: themed("var(--danger)"),
      },
      fontFamily: {
        sans: ["var(--font-geist-sans)", "system-ui", "-apple-system", "sans-serif"],
        mono: ["var(--font-geist-mono, ui-monospace)", "monospace"],
      },
      borderRadius: {
        xl: "16px",
        "2xl": "20px",
        "3xl": "28px",
      },
      boxShadow: {
        soft: "var(--shadow-soft)",
        lift: "var(--shadow-lift)",
      },
      backgroundImage: {
        sunrise: "linear-gradient(135deg, var(--grad-a) 0%, var(--grad-b) 100%)",
      },
      keyframes: {
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "slide-up": {
          from: { opacity: "0", transform: "translateY(10px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "check-pop": {
          "0%": { transform: "scale(1)" },
          "45%": { transform: "scale(1.25)" },
          "100%": { transform: "scale(1)" },
        },
        breathe: {
          "0%, 100%": { transform: "scale(1)", opacity: "0.85" },
          "50%": { transform: "scale(1.06)", opacity: "1" },
        },
        shake: {
          "0%, 100%": { transform: "translateX(0)" },
          "20%": { transform: "translateX(-9px)" },
          "40%": { transform: "translateX(8px)" },
          "60%": { transform: "translateX(-6px)" },
          "80%": { transform: "translateX(4px)" },
        },
        ripple: {
          from: { transform: "scale(1)", opacity: "0.45" },
          to: { transform: "scale(1.75)", opacity: "0" },
        },
        swell: {
          "0%, 100%": { transform: "scale(1)" },
          "50%": { transform: "scale(var(--swell, 1.04))" },
        },
      },
      animation: {
        "fade-in": "fade-in 220ms ease-out backwards",
        "slide-up": "slide-up 260ms cubic-bezier(0.22, 1, 0.36, 1) backwards",
        "check-pop": "check-pop 320ms cubic-bezier(0.34, 1.56, 0.64, 1)",
        breathe: "breathe 2.6s ease-in-out infinite",
        shake: "shake 420ms ease-in-out",
        ripple: "ripple 2.2s ease-out infinite backwards",
        swell: "swell 3.8s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
