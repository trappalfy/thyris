import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const alt = "Thyris · Perpetuals for Solana's most active tokens";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Same card for X. Static OG card: the mark as a window on the right, the hero line on the left. No tickers, no prices. */
export default async function OgImage() {
  const fonts = join(process.cwd(), "node_modules/geist/dist/fonts");
  const [light, mono] = await Promise.all([
    readFile(join(fonts, "geist-sans/Geist-Light.ttf")),
    readFile(join(fonts, "geist-mono/GeistMono-Medium.ttf")),
  ]);
  const mark = await readFile(join(process.cwd(), "public/brand/thyris-mark.svg"), "utf8");
  const markUri = `data:image/svg+xml;base64,${Buffer.from(mark).toString("base64")}`;

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#070B0A", position: "relative" }}>
        {/* the window: interior tone behind the mark, cropped by the right edge */}
        <div
          style={{
            position: "absolute",
            right: -90,
            top: 35,
            width: 560,
            height: 560,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: "rotate(-7deg)",
          }}
        >
          <div style={{ position: "absolute", width: 222, height: 222, background: "#112a25", transform: "rotate(45deg)" }} />
          <img src={markUri} width={560} height={560} alt="" />
        </div>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "72px 80px", width: 860 }}>
          <div style={{ display: "flex", fontFamily: "Geist Mono", fontSize: 22, letterSpacing: 7, color: "#E7F0ED" }}>THYRIS</div>
          <div style={{ display: "flex", flexDirection: "column", fontFamily: "Geist", fontWeight: 300, fontSize: 62, lineHeight: 1.08, letterSpacing: -1.3 }}>
            <span style={{ color: "#E7F0ED" }}>Every token that moves,</span>
            <span style={{ color: "#C4E4E1" }}>long or short.</span>
          </div>
          <div style={{ display: "flex", fontFamily: "Geist", fontWeight: 300, fontSize: 26, color: "#A5B6B1", lineHeight: 1.35, maxWidth: 560 }}>
            Perpetuals for Solana&apos;s most active tokens. Margin secured by post-quantum signatures.
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Geist", data: light, weight: 300, style: "normal" },
        { name: "Geist Mono", data: mono, weight: 500, style: "normal" },
      ],
    },
  );
}
