// Build a static frontend update while retaining previous content-hashed assets.
// Open tabs can still request files from the previous UI during a Pages rollout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const output = join(root, "dist");
const privateDirectory = join(root, ".private");
mkdirSync(privateDirectory, { mode: 0o700, recursive: true });
const workspace = mkdtempSync(join(privateDirectory, "ui-build-"));
const candidate = join(workspace, "candidate");
const previous = join(workspace, "previous");
let retained = 0;
let keepWorkspace = false;
try {
  execFileSync("npm", ["run", "typecheck"], { cwd: root, stdio: "inherit" });
  execFileSync(
    "npm",
    ["exec", "--", "vite", "build", "--outDir", candidate, "--emptyOutDir"],
    { cwd: root, stdio: "inherit" },
  );
  const previousAssets = join(output, "assets");
  const nextAssets = join(candidate, "assets");
  if (existsSync(previousAssets)) {
    // Track SHA-256 hashes of freshly emitted assets so renamed identical files
    // (e.g. CharacterCompanions-*.css vs PersonaDesktop-*.css) are never both
    // uploaded to Cloudflare Pages, where duplicate hashes can serve SPA HTML.
    const nextHashes = new Set();
    for (const entry of readdirSync(nextAssets, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      nextHashes.add(
        createHash("sha256")
          .update(readFileSync(join(nextAssets, entry.name)))
          .digest("hex"),
      );
    }
    for (const entry of readdirSync(previousAssets, { withFileTypes: true })) {
      // Only Vite's content-hashed public build artifacts are carried forward.
      if (
        !entry.isFile() ||
        !/^[\w.-]+-[\w-]{8,}\.[a-z0-9]+$/i.test(entry.name)
      )
        continue;
      const source = join(previousAssets, entry.name);
      const destination = join(nextAssets, entry.name);
      if (existsSync(destination)) continue;
      const hash = createHash("sha256")
        .update(readFileSync(source))
        .digest("hex");
      if (nextHashes.has(hash)) continue;
      copyFileSync(source, destination);
      nextHashes.add(hash);
      retained++;
    }
  }
  if (existsSync(output)) renameSync(output, previous);
  try {
    renameSync(candidate, output);
  } catch (error) {
    if (existsSync(previous)) {
      try {
        renameSync(previous, output);
      } catch {
        keepWorkspace = true;
        console.error(`Previous build preserved in ${previous}`);
      }
    }
    throw error;
  }
  console.log(
    `UI build ready in dist. Retained ${retained} previous hashed static assets.`,
  );
} finally {
  if (!keepWorkspace) rmSync(workspace, { recursive: true, force: true });
}
