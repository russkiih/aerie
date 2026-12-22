// Draws a 1200x630 title card for every post in web/content/autopilot whose
// coverImage is a local "/blog-covers/<slug>.png", in Aerie's own look.
// The images are committed, so the site build never needs a browser.
//
//   cd web && npm run build      # once: the card uses the built site font
//   cd ../scripts && CHROME_PATH=/path/to/chrome node blog-covers.mjs
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const built = path.join(process.env.WEB_OUT || path.join(web, "out"), "_next", "static");
const css = fs.readdirSync(path.join(built, "css")).map((f) => fs.readFileSync(path.join(built, "css", f), "utf8")).join("\n");
// The Latin file of the site's sans font.
const face = [...css.matchAll(/@font-face\{[^}]*Hanken_Grotesk[^}]*\}/g)].map((m) => m[0]).find((f) => f.includes("u+00??"));
if (!face) throw new Error("Site font not found: build web/ first.");
const font = fs.readFileSync(path.join(built, "media", face.match(/media\/([^)]+\.woff2)/)[1])).toString("base64");
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const card = (title) => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Card;src:url(data:font/woff2;base64,${font});font-weight:100 900}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;padding:72px 80px;display:flex;flex-direction:column;justify-content:space-between;
 font-family:Card;color:#f5f0e8;background:radial-gradient(900px 520px at 100% 0,#3a2a20 0,#1b1917 70%)}
.brand{display:flex;align-items:center;gap:20px;font-size:34px;font-weight:600;letter-spacing:-.015em}
.mark{width:68px;height:68px;border-radius:19px;border:2px solid #3a342d;background:linear-gradient(180deg,#282219,#1e1b17);display:grid;place-items:center}
h1{font-size:${title.length > 62 ? 62 : 70}px;line-height:1.12;font-weight:600;letter-spacing:-.03em;text-wrap:balance}
.foot{display:flex;align-items:center;gap:18px;font-size:27px;color:#b3a89b}
.foot i{width:44px;height:5px;border-radius:3px;background:#d97757}
</style><div class="brand"><span class="mark"><svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M3 20L10 6l3.5 7L16 9l5 11H3z" stroke="#d97757" stroke-width="1.7" stroke-linejoin="round"/></svg></span>Aerie</div>
<h1>${esc(title)}</h1><div class="foot"><i></i>One dashboard for every Firebase project</div>`;

const dir = path.join(web, "content", "autopilot");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".md"))) {
  const raw = fs.readFileSync(path.join(dir, file), "utf8");
  const cover = raw.match(/^coverImage: "(\/blog-covers\/[a-z0-9-]+\.png)"$/m)?.[1];
  const title = raw.match(/^title: (".*")$/m)?.[1];
  if (!cover || !title) continue;
  await page.setContent(card(JSON.parse(title)));
  await page.evaluate(() => document.fonts.ready);
  const out = path.join(web, "public", cover);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await page.screenshot({ path: out });
  console.log(cover);
}
await browser.close();
