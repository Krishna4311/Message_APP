import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function staticDeployment(projectUrl?: string): Plugin {
  return {
    name: "message-grid-static",
    apply: "build",
    generateBundle(_options, bundle) {
      // Fail immediately if a build omits gitignored skin textures (which Vite
      // otherwise leaves as unresolved url(...skins/...) paths in CSS).
      for (const [file, chunk] of Object.entries(bundle)) {
        if (file.endsWith(".css") && chunk.type === "asset") {
          const css =
            typeof chunk.source === "string"
              ? chunk.source
              : Buffer.from(chunk.source).toString("utf8");
          if (/url\(\s*['"]?[^)'"]*skins\//.test(css)) {
            throw new Error(
              `Unresolved skin texture URL in ${file}. Ensure skins/ exists before building.`,
            );
          }
        }
      }
      const assets = Object.keys(bundle)
        .filter((file) => file.startsWith("assets/"))
        .sort()
        .map((file) => `/${file}`);
      // Precache only the core shell and Latin font subset; other font subsets
      // cache lazily on demand to reduce initial SW install bandwidth.
      const precacheAssets = assets.filter(
        (file) =>
          !file.endsWith(".woff2") ||
          file.includes("manrope-latin-wght-normal"),
      );
      const cacheVersion = createHash("sha256")
        .update(assets.join("\n"))
        .digest("hex")
        .slice(0, 16);
      const worker = readFileSync("service-worker/sw.js", "utf8")
        .replace(
          "/* BUILD_CACHE */",
          JSON.stringify(`message-grid-${cacheVersion}`),
        )
        .replace(
          "/* BUILD_ASSETS */",
          JSON.stringify([
            "/",
            "/manifest.webmanifest",
            "/icon-192.png",
            "/icon-512.png",
            "/icon-maskable-512.png",
            ...precacheAssets,
          ]),
        );
      this.emitFile({ type: "asset", fileName: "sw.js", source: worker });
      const connect = ["'self'"];
      if (projectUrl) {
        const url = new URL(projectUrl);
        connect.push(
          url.origin,
          `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}`,
        );
      }
      const csp = `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src ${connect.join(" ")}; img-src 'self' data:; media-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        // Use a short HTTP max-age instead of immutable so a brief Cloudflare
        // Pages SPA text/html fallback during deploy cannot poison browser HTTP
        // cache for a year; sw.js caches verified non-HTML /assets/* permanently.
        source: `/*\n  Content-Security-Policy: ${csp}\n  Strict-Transport-Security: max-age=31536000; includeSubDomains\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Resource-Policy: same-origin\n  X-Permitted-Cross-Domain-Policies: none\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  Permissions-Policy: microphone=(self), camera=(), geolocation=()\n  X-Frame-Options: DENY\n/assets/*\n  Cache-Control: public, max-age=60, must-revalidate\n/sw.js\n  Cache-Control: no-cache\n/index.html\n  Cache-Control: no-cache\n`,
      });
    },
  };
}
export default defineConfig(({ mode }) => {
  const envDir = mode === "e2e" ? "/tmp/message-grid-e2e-stack" : process.cwd();
  const localPreview = mode === "ui-preview";
  return {
    envDir: localPreview ? false : envDir,
    plugins: [
      react(),
      staticDeployment(
        localPreview
          ? undefined
          : loadEnv(mode, envDir, "VITE_").VITE_SUPABASE_URL,
      ),
    ],
    server: { host: "127.0.0.1" },
    build: {
      sourcemap: false,
      chunkSizeWarningLimit: 250,
      // Keep fonts as /assets/*.woff2 files so strict font-src 'self' CSP
      // never blocks small subsets that Vite would otherwise inline as data:.
      assetsInlineLimit: (filePath) =>
        filePath.endsWith(".woff2") ? false : undefined,
    },
  };
});
