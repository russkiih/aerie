// Film 2: one press copies the numbers, Claude says what they mean.
// Invented project and numbers, and an example of an answer, marked as one.
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Arrow, Burst, c, glide, go, Key, Mark, mix, mix3, pop, press, project, Ring, Say, Stage, useFace, World } from "./kit.jsx";

export const LENGTH = 720;
const HIT = 92, FLY = 128, LAND = 172, READ = 250, END = 560, OUT = 676;
const ROWS = [["reddit.com", "60", "300"], ["google", "74", "75"], ["(direct)", "45", "45"]];

/** The brief: numbers with the Ask Claude button under them. */
function Brief({ f }) {
  const face = useFace(1500, 1000, ({ g, type, box }) => {
    type("Paper Kites", 80, 160, 112, c.ink, 820);
    box(1010, 64, 410, 128, 64, c.down);
    type("▼ 57%", 1215, 158, 92, "#fff", 840, "center");
    type("This week", 1080, 330, 58, c.soft, 640, "right");
    type("Normal", 1420, 330, 58, c.soft, 640, "right");
    ROWS.forEach(([name, now, usual], i) => {
      const y = 450 + i * 132;
      box(80, y - 98, 1340, 4, 2, "#eaddd4");
      type(name, 80, y, 84, c.ink, 720);
      type(now, 1080, y, 88, i ? c.ink : c.down, 840, "right");
      type(usual, 1420, y, 88, c.soft, 680, "right");
    });
  });
  const button = useFace(1000, 260, ({ type }) => type("Ask Claude", 500, 172, 136, "#fff", 820, "center"));
  const back = f >= OUT;
  if (f > FLY + 60 && !back) return null;
  const leave = back ? 1 - go(f, OUT, 40) : glide(f, FLY, 44);
  const down = press(f, HIT, 20);
  const sway = Math.sin((f / LENGTH) * Math.PI * 4) * 0.04;
  return (
    <group position={[back ? -leave * 14 : 0, 2.35 + leave * (back ? 1 : -1.2), 1.4 - (back ? 0 : leave * 9)]} rotation={[0.62, sway + (back ? leave * -0.9 : 0), 0]} scale={back ? 1 : 1 - leave * 0.75}>
      <Key size={[6.3, 0.34, 4.2]} r={0.16} inset={0.08} color={c.white} face={face} />
      <Key size={[3.1, 0.46, 0.86]} r={0.2} inset={0.06} color={c.clay} face={button} position={[0, 0.34 - down * 0.24, 2.05]} />
    </group>
  );
}

/** The numbers in flight: they leave the brief as chips and drop into the chat. */
const CHIPS = [["179", c.white], ["420", c.white], ["▼ 57%", c.down], ["60", c.white], ["300", c.white], ["reddit.com", c.white]];
function Chip({ f, i }) {
  const [text, color] = CHIPS[i];
  const wide = text.length > 6;
  const w = wide ? 2.5 : 1.55;
  const face = useFace(wide ? 740 : 460, 230, ({ type, w: fw }) => type(text, fw / 2, 156, wide ? 116 : 128, color === c.white ? c.ink : "#fff", 840, "center"));
  const from = HIT + 6 + i * 3, dive = FLY + 14 + i * 6;
  const t = pop(f, from, 13, 110), d = glide(f, dive, 34);
  if (t <= 0.01 || d >= 1) return null;
  const a = (i / CHIPS.length) * Math.PI * 2 + f / 46;
  const ring = [Math.cos(a) * 3.35, 3.7 + Math.sin(f / 13 + i) * 0.16, 1.2 + Math.sin(a) * 2.1];
  const p = mix3(mix3([0, 2.4, 2.4], ring, t), [0, 0.5, 1.4], d);
  p[1] += Math.sin(d * Math.PI) * 1.9;
  return <Key size={[w, 0.3, 0.76]} r={0.14} inset={0.05} color={color} face={face} position={p} rotation={[0.72 + d * 5, Math.sin(a) * 0.3, Math.cos(a) * 0.16 + d * 2]} scale={t * (1 - d * 0.75)} />;
}

const ANSWER = [
  ["What changed", c.clay], ["240 of the 241 lost visits", c.ink], ["came from reddit.com.", c.ink],
  ["Likely reason (a guess)", c.clay], ["A post there stopped", c.ink], ["bringing people.", c.ink],
  ["Do first", c.clay], ["Find that post. If it faded,", c.ink], ["share something new.", c.ink],
];
function Chat({ f }) {
  if (f < FLY || f > END + 44) return null;
  return <ChatCard f={f} />;
}
function ChatCard({ f }) {
  const n = Math.max(0, Math.min(ANSWER.length, (f - READ) / 21));
  const shown = Math.ceil(n * 12) / 12;
  const sent = go(f, LAND, 16), scroll = glide(f, READ - 18, 22);
  const dots = f >= LAND + 18 && f < READ - 2 ? Math.floor((f - LAND) / 9) % 3 : -1;
  const face = useFace(1500, 1290, ({ g, type, box }) => {
    // What was copied arrives first, then scrolls up as the answer is written.
    const up = scroll * 620;
    if (sent > 0) {
      g.globalAlpha = sent;
      box(330, 220 - up, 1090, 500, 60, "#f6e8df");
      type("My website analytics", 390, 330 - up, 82, c.ink, 780);
      type("from Aerie. What changed,", 390, 432 - up, 82, c.ink, 780);
      type("and what do I do first?", 390, 534 - up, 82, c.ink, 780);
      type("Pasted from Aerie", 390, 654 - up, 60, c.clayDeep, 740);
      g.globalAlpha = 1;
    }
    if (dots >= 0) [0, 1, 2].forEach((i) => { g.beginPath(); g.arc(120 + i * 74, 850 - up, dots === i ? 27 : 19, 0, 7); g.fillStyle = dots === i ? c.clay : "#dcc6b9"; g.fill(); });
    box(0, 0, 1500, 170, 0, c.white);
    type("Your Claude chat", 80, 122, 62, c.soft, 720);
    box(980, 62, 440, 88, 44, "#f3e4da");
    type("Example answer", 1200, 123, 50, c.clayDeep, 740, "center");
    let y = 268;
    ANSWER.forEach(([text, color], i) => {
      const head = color === c.clay;
      if (head && i) y += 38;
      const part = Math.max(0, Math.min(1, shown - i));
      if (part > 0) type(text.slice(0, Math.ceil(text.length * part)), 80, y, head ? 62 : 100, color, head ? 760 : 780);
      y += head ? 104 : 116;
    });
  }, [shown, sent, scroll, dots]);
  const t = pop(f, FLY + 4, 15, 90), off = glide(f, END, 36);
  const gulp = [0, 1, 2, 3, 4, 5].reduce((s, i) => s + press(f, FLY + 44 + i * 6, 12), 0);
  const sway = Math.sin(f / 44) * 0.035;
  return (
    <group position={[0, mix(-2.5, 2.5, t) + off * 9, 1.4]} rotation={[mix(0.1, 0.72, t), sway, 0]} scale={(1 + gulp * 0.012) * mix(0.7, 1, t)}>
      <Key size={[6.3, 0.36, 5.42]} r={0.17} inset={0.08} color={c.white} face={face} />
    </group>
  );
}

function Finish({ f }) {
  if (f < END + 8 || f > OUT + 22) return null;
  const t = pop(f, END + 14, 14, 90), gone = go(f, OUT - 6, 24);
  const s = 1.52 * t * (1 - gone * gone);
  return s < 0.02 ? null : (
    <Key size={[2.06, 0.6, 2.06]} r={0.24} color={c.clay} position={[0, mix(7, 2.75, t), 1.2]} scale={s} rotation={[0.62, mix(-3.4, 0, t) + Math.sin((f - END) / 30) * 0.14 + gone * 1.5, -0.08]}>
      <group position-y={0.33}><Mark size={0.78} /></group>
    </Key>
  );
}

function viewAt(f) {
  const a = { pos: [0, 8.8, 12.6], look: [0, 3.0, 0.9] }, b = { pos: [-1.1, 9.6, 12.4], look: [0, 3.15, 1] };
  const d = { pos: [0.8, 9.4, 12.2], look: [0, 3.05, 1.1] }, e = { pos: [0, 8.2, 12.6], look: [0, 2.75, 0.8] };
  let v = a;
  for (const [from, len, next] of [[HIT + 6, 60, b], [READ - 10, 220, d], [END, 56, e], [OUT - 6, 46, a]]) {
    const t = glide(f, from, len);
    v = { pos: mix3(v.pos, next.pos, t), look: mix3(v.look, next.look, t) };
  }
  return v;
}

export function AskWhy() {
  const f = useCurrentFrame();
  const at = project(viewAt(HIT), [0.85, 1.5, 3.3]);
  const cta = go(f, END + 58, 24) * (1 - go(f, OUT - 12, 14));
  return (
    <Stage>
      <AbsoluteFill>
        <World view={viewAt(f)}>
          <Ring f={f} from={HIT + 2} at={[0, 0, 2]} size={12} color={c.clay} />
          <Burst f={f} from={HIT + 2} at={[0, 1.4, 3.2]} color={c.clay} n={18} />
          <Brief f={f} />
          {CHIPS.map((chip, i) => <Chip key={chip[0]} f={f} i={i} />)}
          <Chat f={f} />
          <Finish f={f} />
        </World>
      </AbsoluteFill>
      <Say lines={[["You", "see", "the", ["drop.", c.down]]]} from={-60} to={HIT + 4} y={80} />
      <Say lines={[["Hand", "it", "to", ["Claude.", c.clay]]]} from={HIT + 16} to={READ - 26} y={80} />
      <Say lines={[["Ask", "it", ["why.", c.clay]]]} from={READ - 10} to={END - 6} y={64} />
      <Say lines={[["Your", "numbers."], [["Claude’s", c.clay], ["answer.", c.clay]]]} from={END + 20} to={OUT - 8} />
      <Say lines={[["You", "see", "the", ["drop.", c.down]]]} from={OUT + 10} to={LENGTH + 60} y={80} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 56, textAlign: "center", opacity: cta, transform: `translateY(${(1 - cta) * 30}px)` }}>
        <span style={{ display: "inline-block", padding: "24px 46px", borderRadius: 60, background: c.ink, color: "#fff", fontSize: 44, fontWeight: 720, letterSpacing: -1 }}>Works on the free plan</span>
      </div>
      <Arrow path={[[0, [1030, 900]], [40, [1030, 900]], [HIT - 6, at], [HIT + 16, at], [HIT + 60, [1080, 930]], [LENGTH - 1, [1030, 900]]]} clicks={[HIT]} hide={f < OUT ? END : undefined} />
    </Stage>
  );
}
