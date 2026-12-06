/**
 * Generate the TypeScript clients from the Anchor IDLs (`pnpm --filter @thyris/sdk generate`).
 * Source of truth: target/idl/*.json from `anchor build`, copied into idl/ so the package builds
 * without the Rust toolchain. Re-run after any program change.
 */
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFromRoot } from "codama";
import { rootNodeFromAnchor, type AnchorIdl } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(pkg, "../..");

for (const name of ["thyris_vault", "thyris_perps"] as const) {
  const built = path.join(repo, "target/idl", `${name}.json`);
  const local = path.join(pkg, "idl", `${name}.json`);
  if (existsSync(built)) copyFileSync(built, local);
  const idl = JSON.parse(readFileSync(local, "utf8")) as AnchorIdl;
  const codama = createFromRoot(rootNodeFromAnchor(idl));
  const folder = name === "thyris_vault" ? "vault" : "perps";
  await codama.accept(
    renderVisitor(pkg, {
      generatedFolder: `src/generated/${folder}`,
      kitImportStrategy: "rootOnly",
      syncPackageJson: false,
      deleteFolderBeforeRendering: true,
    }),
  );
  console.log(`generated src/generated/${folder} from ${path.relative(repo, local)}`);
}
