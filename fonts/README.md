# Font variants (THYRIS-REDO §5)

**Chosen: F1** (Zodiak, Switzer, JetBrains Mono), by the owner on 7 December 2026. It is applied in `apps/web/src/fonts/index.ts`. Screens of the whole site with it are in `qa/r6`.

The rest of this page is the comparison as it was sent. Newsreader / Geist / Geist Mono were the temporary choice. Each variant below changes only the three font roles; layout, sizes, weights and colours stay as they are. `compare.png` puts all of them side by side with the current set.

Every folder has the same shots at 1440: `hero`, `markets`, `ticket` (the terminal), and `footer` for the Greek line. `variant.css` is the whole change for that variant: `@font-face` rules plus `--ff-display`, `--ff-ui` and `--ff-mono` (the `--font-*` roles in `globals.css` read these).

| | Headings | Text | Numbers | Font files on a first visit | Licence |
|---|---|---|---|---|---|
| now | Newsreader | Geist | Geist Mono | 159 KB | OFL |
| F1 · contrast serif | Zodiak | Switzer | JetBrains Mono | about 138 KB | ITF FFL, OFL |
| F2 · classic editorial | Bodoni Moda | Hanken Grotesk | IBM Plex Mono | about 104 KB | OFL |
| F3 · no serif | Host Grotesk | Host Grotesk | Geist Mono | about 58 KB | OFL |

## Checked for each variant

- **Licence.** Free for commercial use (texts in `licenses/`).
- **Tabular figures.** Switzer, Hanken Grotesk and Host Grotesk all have equal-width digits by default, and the numbers themselves are always set in the mono face.
- **Greek.** None of the heading faces has Greek. The footer's θυρίς falls back to a matching Greek font: Noto Serif Display Italic for F1 and F2, Noto Sans Italic for F3. It is cut down to those five letters, about 1 KB. Today that word falls back to the system serif.

## Notes before choosing

- **F1.** Zodiak and Switzer come from Fontshare under the ITF Free Font License 2.0 (August 2026). It allows self-hosting on our own site. It forbids:
  - modifying the files, which includes subsetting and format conversion;
  - redistributing them, which includes a public repository.

  The official `.woff2` files would ship as they are. If this repository is ever public, they must stay out of git and be fetched at build time.
- **F2.** Bodoni Moda's lightest weight is 400, so headings are one step heavier than the 300 the spec sets. Its optical size axis does follow the `opsz` values the CSS already sets. IBM Plex Mono has the reserved font name "Plex", so we would ship IBM's own web files instead of our own subsets.
- **F3.** One family for headings and text, with the smallest download.

## Sources

- Google Fonts repository (`github.com/google/fonts/ofl/...`): Bodoni Moda, Hanken Grotesk, Host Grotesk, IBM Plex Mono, JetBrains Mono, Noto Serif Display, Noto Sans.
- Fontshare (`fontshare.com`): Zodiak, Switzer.

The chosen variant goes into `apps/web/src/fonts/index.ts` through `next/font/local`, like the current fonts. OFL fonts are cut to Latin and to the weights the CSS uses.
