// Isolated local preview: same shell, manifest and chat UI, no auth or remote data.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build, preview } from "vite";

const mode = "ui-preview";
const outDir = ".private/ui-review";
await build({
  mode,
  build: { outDir, emptyOutDir: true },
  plugins: [
    {
      name: "synthetic-ui-preview",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const entry = 'src="/src/main.tsx"';
          if (!html.includes(entry)) throw new Error("Preview entry changed");
          return html.replace(entry, 'src="/scripts/dev/ui-preview.tsx"');
        },
      },
    },
  ],
});
const headers = await readFile(join(outDir, "_headers"), "utf8");
const csp = headers.match(/  Content-Security-Policy: (.+)/)?.[1];
if (!csp?.includes("connect-src 'self';"))
  throw new Error("Preview requires same-origin connections only");
const server = await preview({
  mode,
  build: { outDir },
  preview: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5184,
    headers: { "Content-Security-Policy": csp, "Cache-Control": "no-store" },
  },
});
server.printUrls();
