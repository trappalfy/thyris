import localFont from "next/font/local";

/**
 * Self-hosted font files (THYRIS-REDO §3.0, temporary until the font phase §5).
 * Each loader only exposes its files as --ff-*; the roles --font-display / --font-ui / --font-mono
 * are set in one place, globals.css @theme. Changing a font means changing these files and that block.
 */
export const fontDisplay = localFont({
  src: [
    { path: "./newsreader-latin-opsz-normal.woff2", weight: "200 800", style: "normal" },
    { path: "./newsreader-latin-opsz-italic.woff2", weight: "200 800", style: "italic" },
  ],
  variable: "--ff-display",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
});

export const fontUi = localFont({
  src: "./geist-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--ff-ui",
  display: "swap",
  fallback: ["system-ui", "Helvetica Neue", "Arial", "sans-serif"],
});

export const fontMono = localFont({
  src: "./geist-mono-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--ff-mono",
  display: "swap",
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

export const fontVars = `${fontDisplay.variable} ${fontUi.variable} ${fontMono.variable}`;
