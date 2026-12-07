#!/usr/bin/env node
/**
 * Puts the Fontshare fonts (Zodiak, Switzer) in src/fonts/fontshare/ before `next dev` and `next build`.
 *
 * Why a download and not files in git: they are licensed under the ITF Free Font License 2.0, which
 * allows self-hosting on our own site but not redistribution through a public repository, and not
 * any change to the files (no subsetting, no conversion). So the official .woff2 files are fetched
 * from Fontshare and used exactly as published. The licence text is saved next to them.
 *
 * Each file is pinned by SHA-256. If Fontshare republishes a file, the build stops with a message:
 * look at the new release, then update the hash below.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "fonts", "fontshare");

const FAMILIES = [
  {
    slug: "zodiak",
    files: [
      ["Zodiak_Complete/Fonts/WEB/fonts/Zodiak-Light.woff2", "Zodiak-Light.woff2", "b06471b6206f232b57c5545de7635ba6a3c0b1e4baf48a598ab836f333a4706b"],
      ["Zodiak_Complete/Fonts/WEB/fonts/Zodiak-LightItalic.woff2", "Zodiak-LightItalic.woff2", "5b9fe678bb9d29fd3d9768472b1b606d826bec4c2b0a4addb63ad5658564558b"],
      ["Zodiak_Complete/Fonts/WEB/fonts/Zodiak-Regular.woff2", "Zodiak-Regular.woff2", "da3914607ef2f232df22f80bb5cb783c88ae41eb9307c1a7be44dc79fdbf324c"],
      ["Zodiak_Complete/License/FFL.txt", "FFL.txt", "145e7fe2429a3336ba215c070ef722000e01348a3e1baaa127e871bb5012f554"],
    ],
  },
  {
    slug: "switzer",
    files: [["Switzer_Complete/Fonts/WEB/fonts/Switzer-Variable.woff2", "Switzer-Variable.woff2", "d1bf801ffb1a6096def70a7c532255722ad87d948b13a8a586e342f7091f8ee4"]],
  },
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const present = ([, name, hash]) => existsSync(join(OUT, name)) && sha256(readFileSync(join(OUT, name))) === hash;

/** The entries of a plain (non-zip64) archive, read from its central directory. */
function unzip(zip) {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive");
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, () => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error(`unsupported compression ${method} for ${name}`);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const family of FAMILIES) {
    if (family.files.every(present)) continue;
    const url = `https://api.fontshare.com/v2/fonts/download/${family.slug}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    const entries = unzip(Buffer.from(await res.arrayBuffer()));
    for (const [entry, name, hash] of family.files) {
      const read = entries.get(entry);
      if (!read) throw new Error(`${entry} is missing from the ${family.slug} download`);
      const buf = read();
      const got = sha256(buf);
      if (got !== hash) {
        throw new Error(`${name} from Fontshare changed (sha256 ${got}). Review the new release, then update the pin in scripts/fetch-fonts.mjs.`);
      }
      writeFileSync(join(OUT, name), buf);
    }
    console.log(`fonts: ${family.slug} fetched from Fontshare`);
  }
}

main().catch((e) => {
  console.error(`fonts: ${e.message}`);
  process.exit(1);
});
