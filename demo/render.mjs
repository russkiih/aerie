// Renders both clips and their still images into web/public/clips.
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const out = here("../web/public/clips/");
mkdirSync(out, { recursive: true });
const serveUrl = await bundle({ entryPoint: here("./src/index.jsx"), publicDir: here("../web/public/fonts") });
const browserExecutable = process.env.CHROME_PATH || null;

// The still is the frame that says the most without moving.
for (const [id, still] of [["what-happened", 30], ["ask-claude", 360]]) {
  const composition = await selectComposition({ serveUrl, id, browserExecutable });
  await renderMedia({
    serveUrl, composition, browserExecutable, codec: "h264", crf: 23, pixelFormat: "yuv420p",
    muted: true, imageFormat: "png", x264Preset: "slow", outputLocation: `${out}${id}-v1.mp4`,
  });
  await renderStill({ serveUrl, composition, browserExecutable, frame: still, imageFormat: "webp", output: `${out}${id}-v1.webp` });
  console.log("rendered", id);
}
