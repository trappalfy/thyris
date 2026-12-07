import localFont from "next/font/local";

/**
 * Fonts, variant F1 chosen by the owner (THYRIS-REDO §5, see /fonts at the repo root).
 * Each loader only exposes its files as --ff-*; the roles --font-display / --font-ui / --font-mono
 * are set in one place, globals.css @theme.
 *
 * Zodiak and Switzer (ITF Free Font License) are not in git: scripts/fetch-fonts.mjs downloads the
 * official files from Fontshare into ./fontshare before dev and build, and they ship unmodified.
 * JetBrains Mono and the Greek fallback (OFL) are cut to what the site uses and live here.
 */
export const fontDisplay = localFont({
  src: [
    { path: "./fontshare/Zodiak-Light.woff2", weight: "300", style: "normal" },
    { path: "./fontshare/Zodiak-LightItalic.woff2", weight: "300", style: "italic" },
    { path: "./fontshare/Zodiak-Regular.woff2", weight: "400", style: "normal" },
  ],
  variable: "--ff-display",
  display: "swap",
  adjustFontFallback: "Times New Roman",
  fallback: ["Georgia", "Times New Roman", "serif"],
});

/**
 * Zodiak has no Greek. This face holds only the five letters of θυρίς (Noto Serif Display Italic,
 * light) and, through unicode-range, is downloaded only on a page that shows Greek.
 */
export const fontGreek = localFont({
  src: "./noto-serif-display-greek-italic.woff2",
  weight: "100 900",
  style: "italic",
  variable: "--ff-greek",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0370-03FF" }],
});

export const fontUi = localFont({
  src: "./fontshare/Switzer-Variable.woff2",
  weight: "100 900",
  variable: "--ff-ui",
  display: "swap",
  fallback: ["system-ui", "Helvetica Neue", "Arial", "sans-serif"],
});

export const fontMono = localFont({
  src: "./jetbrains-mono-latin-wght.woff2",
  weight: "400 600",
  variable: "--ff-mono",
  display: "swap",
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

export const fontVars = `${fontDisplay.variable} ${fontGreek.variable} ${fontUi.variable} ${fontMono.variable}`;
