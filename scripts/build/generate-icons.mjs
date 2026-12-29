// Rebuild local PWA artwork from the same geometry as the animated React mark.
// Run with Node 24 and the project's Playwright Chromium or CHROME_PATH.
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { mark } from "../../src/lib/brand.ts";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
});
try {
  const page = await browser.newPage();
  for (const [name, width, height, size] of [
    ["icon-192", 192, 192, 192],
    ["icon-512", 512, 512, 512],
    ["icon-maskable-512", 512, 512, 512],
    ["og-preview", 1200, 630, 220],
  ]) {
    const png = await page.evaluate(
      ({ name, width, height, size, mark }) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        const maskable = name === "icon-maskable-512";
        if (name === "og-preview") {
          ctx.fillStyle = "#1d1c25";
          ctx.fillRect(0, 0, width, height);
        }
        ctx.translate(width / 2, height / 2);
        ctx.scale(size / 48, size / 48);
        ctx.fillStyle = mark.tile;
        ctx.beginPath();
        ctx.roundRect(-24, -24, 48, 48, maskable ? 0 : 14);
        ctx.fill();
        // Keep the full symbol inside the central 40%-radius safe circle.
        if (maskable) ctx.scale(0.9, 0.9);
        ctx.translate(-24, -24);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = mark.weight;
        ctx.strokeStyle = mark.inner;
        ctx.stroke(new Path2D(mark.innerPath));
        ctx.strokeStyle = mark.outer;
        ctx.stroke(new Path2D(mark.outerPath));
        return canvas.toDataURL("image/png").split(",")[1];
      },
      { name, width, height, size, mark },
    );
    await writeFile(
      new URL(`../../public/${name}.png`, import.meta.url),
      Buffer.from(png, "base64"),
    );
  }
} finally {
  await browser.close();
}
