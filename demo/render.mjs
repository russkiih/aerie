// Renders the films, their first frame and a still for reduced motion into web/public/clips.
// CHROME_PATH=<chrome-headless-shell> npm run render [id]
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync } from "node:fs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const out = here("../web/public/clips/");
mkdirSync(out, { recursive: true });
mkdirSync(here("./public"), { recursive: true });
copyFileSync(here("./node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2"), here("./public/Hanken Grotesk Variable.woff2"));
const serveUrl = await bundle({ entryPoint: here("./src/index.jsx"), publicDir: here("./public") });
// No graphics card needed: Chrome draws the 3D in software.
const shared = { serveUrl, browserExecutable: process.env.CHROME_PATH || null, chromiumOptions: { gl: "swangle" }, timeoutInMilliseconds: 120_000 };

// The number is the frame that says the most without moving.
for (const [id, still] of [["know-first", 420], ["ask-claude", 500]]) {
  if (process.argv[2] && process.argv[2] !== id) continue;
  const composition = await selectComposition({ ...shared, id });
  if (!process.env.STILLS_ONLY) await renderMedia({
    ...shared, composition, codec: "h264", crf: 24, pixelFormat: "yuv420p", colorSpace: "bt709",
    muted: true, imageFormat: "jpeg", jpegQuality: 95, x264Preset: "slow", outputLocation: `${out}${id}-v1.mp4`,
  });
  for (const [frame, name] of [[0, ""], [still, "-still"]])
    await renderStill({ ...shared, composition, frame, imageFormat: "webp", output: `${out}${id}-v1${name}.webp` });
  console.log("rendered", id);
}
