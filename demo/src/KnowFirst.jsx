// Film 1: tabs all over the place, one press, one board, and what to do first.
// Invented projects and numbers. The words on the big card are the app's own.
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Arrow, Burst, c, cameraAt, glide, go, Key, Mark, mix, mix3, pop, press, project, Ring, Say, Stage, useFace, World } from "./kit.jsx";

export const LENGTH = 700;
const DROP = 128, LAND = 150, HIT = 208, PICK = 338, DO = 470, END = 520, OUT = 648;

// Row by row; the Aerie key takes the middle place.
const TILES = [
  { name: "Blue Lantern", spot: [-1, -1], pos: [-3.1, 1.5, -2.1], rot: [0.5, 0.35, -0.2] },
  { name: "Sample Tools", up: "65%", spot: [0, -1], pos: [0.1, 1.5, -2.6], rot: [0.35, -0.2, 0.12] },
  { name: "Tiny Tides", spot: [1, -1], pos: [3.5, 1.2, -2.0], rot: [0.4, -0.4, 0.22] },
  { name: "Old Orchard", spot: [-1, 0], pos: [-1.55, 1.0, -0.2], rot: [0.25, 0.25, 0.1] },
  { name: "Quiet Otter", up: "28%", spot: [1, 0], pos: [1.65, 1.5, 0.0], rot: [0.5, 0.3, -0.16] },
  { name: "Moss & Co", spot: [-1, 1], pos: [-3.3, 0.8, 1.5], rot: [0.3, 0.5, -0.12] },
  { name: "Paper Kites", down: "57%", spot: [0, 1], pos: [-0.35, 0.8, 2.35], rot: [0.32, -0.25, 0.08] },
  { name: "Corner Loaf", spot: [1, 1], pos: [3.35, 1.0, 1.7], rot: [0.36, -0.5, 0.18] },
];
const PITCH = 2.24;
const place = ([x, z]) => [x * PITCH, 0.21, z * PITCH];
const RED = TILES.findIndex((t) => t.down);
const TABS = [[3, 40], [4, 70], [7, 100]]; // which tile the arrow presses, and when

const line = (g, pts, color, width) => {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineJoin = g.lineCap = "round";
  g.stroke();
};

function Tile({ tile, f, i }) {
  // Before: a console tab that says nothing. After: what happened there.
  const tab = useFace(512, 512, ({ g, type, box }) => {
    box(0, 0, 512, 92, 40, "#eadfd8");
    [44, 84, 124].forEach((x) => { g.beginPath(); g.arc(x, 46, 12, 0, 7); g.fillStyle = "#c9b6aa"; g.fill(); });
    type(tile.name, 36, 176, 60, c.ink, 760);
    line(g, [[40, 330], [120, 300], [200, 318], [290, 270], [380, 296], [470, 262]], "#d8c8bd", 14);
    box(40, 400, 250, 24, 12, "#e6d9d0");
    box(40, 444, 170, 24, 12, "#e6d9d0");
  });
  const told = useFace(512, 512, ({ g, type }) => {
    const on = tile.up || tile.down;
    type(tile.name, 36, 96, 62, on ? "#fff" : c.ink, 780);
    if (!on) {
      type("Steady", 36, 440, 76, c.soft, 780);
      line(g, [[40, 262], [150, 250], [260, 264], [370, 252], [470, 260]], "#d8c8bd", 16);
      return;
    }
    line(g, tile.up ? [[40, 300], [150, 282], [250, 240], [360, 214], [470, 150]] : [[40, 160], [150, 176], [250, 190], [340, 262], [470, 306]], "rgba(255,255,255,.62)", 18);
    g.beginPath();
    const [a, b] = tile.up ? [452, 392] : [392, 452];
    g.moveTo(40, a); g.lineTo(112, a); g.lineTo(76, b); g.closePath();
    g.fillStyle = "#fff"; g.fill();
    type(tile.up || tile.down, 134, 462, 112, "#fff", 860);
  });

  const drift = (Math.sin((f / LENGTH) * Math.PI * 2 * 3 + i * 1.7) * 0.12);
  const back = go(f, OUT + i, 38);
  const home = place(tile.spot);
  const t = pop(f, LAND + 8 + i * 3, 15, 120);
  const knock = Math.sin(Math.min(1, Math.max(0, (f - LAND) / 16)) * Math.PI) * 0.7;
  const dist = Math.abs(tile.spot[0]) + Math.abs(tile.spot[1]);
  const flipAt = HIT + 4 + dist * 9 + i * 2;
  const flip = go(f, flipAt, 34);
  const turned = flip > 0.5;
  const hop = Math.sin(flip * Math.PI) * 0.75;
  const clicked = TABS.filter(([n]) => n === i).reduce((s, [, at]) => s + press(f, at, 22), 0);

  let pos, rot, scale = 1;
  if (f < OUT) {
    // They make room for the key while it falls.
    const part = glide(f, DROP - 2, LAND - DROP) * 0.62;
    const loose = [tile.pos[0] * (1 + part) + Math.sign(tile.pos[0]) * part, tile.pos[1] + drift + knock - clicked * 0.35, tile.pos[2] * (1 + part * 0.35)];
    pos = mix3(loose, home, t);
    pos[1] += hop + Math.sin(Math.min(1, t) * Math.PI) * 0.9;
    rot = mix3(tile.rot, [0, 0, 0], t);
    // Clears the floor for the card, then for the last scene.
    const away = i === RED ? 0 : glide(f, END - 6 + i * 2, 34);
    pos = mix3(pos, [home[0] * 2.6, -0.4, home[2] * 2 - 5], away);
    scale = 1 - away;
  } else {
    pos = mix3([tile.pos[0] * 1.9, 8 + i, tile.pos[2]], [tile.pos[0], tile.pos[1] + drift, tile.pos[2]], back);
    rot = mix3([1.6, 1, -1], tile.rot, back);
  }
  const angle = (turned ? flip - 1 : flip) * Math.PI;
  if (i === RED && f >= PICK + 13 && f < OUT) return null; // the big card has taken over
  if (scale < 0.02) return null;
  const lift = i === RED && f < OUT ? go(f, PICK + 2, 14) : 0;
  const after = turned && f < OUT;
  return (
    <Key
      position={[pos[0], pos[1] + lift * 1.4, pos[2]]}
      rotation={[rot[0] + angle, rot[1], rot[2]]}
      scale={scale}
      color={!after ? c.white : tile.up ? c.up : tile.down ? c.down : c.white}
      face={after ? told : tab}
    />
  );
}

/** What Aerie says about the project that needs attention. */
function BigCard({ f }) {
  const face = useFace(1680, 1180, ({ g, type, box }) => {
    type("Paper Kites", 84, 172, 118, c.ink, 820);
    box(1150, 66, 450, 140, 70, c.down);
    type("▼ 57%", 1375, 168, 100, "#fff", 840, "center");
    type("179 visits this week,", 84, 322, 78, c.soft, 640);
    type("against 420 in a normal week.", 84, 414, 78, c.soft, 640);
    box(60, 500, 1560, 610, 70, c.clay);
    type("Do this first", 130, 620, 76, "#ffe3d6", 740);
    type("Check “reddit.com”: did a", 130, 750, 116, "#fff", 800);
    type("link, post, ad or ranking", 130, 884, 116, "#fff", 800);
    type("there change this week?", 130, 1018, 116, "#fff", 800);
  });
  if (f < PICK + 12 || f > END + 40) return null;
  const t = pop(f, PICK + 6, 15, 95);
  const off = glide(f, END - 4, 34);
  const from = place(TILES[RED].spot);
  const sway = Math.sin((f - PICK) / 38) * 0.035;
  const pos = mix3([from[0], 1.7, from[2]], [0, 3.3, 3.1], t);
  return (
    <group position={[pos[0], pos[1] + off * 7, pos[2]]} rotation={[mix(0, 0.72, t) - press(f, DO, 18) * 0.05, sway, mix(-Math.PI, 0, t) + off * 0.5]} scale={mix(0.32, 1, t)}>
      <Key size={[6.0, 0.36, 4.25]} r={0.17} inset={0.06} color={c.white} face={face} />
    </group>
  );
}

function AerieKey({ f }) {
  if (f < DROP || f > OUT + 24) return null;
  const fall = Math.min(1, (f - DROP) / (LAND - DROP));
  const settle = f >= LAND ? 1 - pop(f, LAND, 8, 260) : 0;
  const hit = press(f, HIT, 18);
  const end = pop(f, END + 14, 14, 90);
  const gone = go(f, OUT - 4, 24);
  const y = 0.3 + (1 - fall * fall) * 11 - settle * 0.12 - hit * 0.2;
  const pos = mix3([0, y, 0], [0, 2.75, 1.2], end);
  const s = mix(1, 1.52, end) * (1 - gone * gone);
  if (s < 0.02) return null;
  return (
    <Key size={[2.06, 0.6, 2.06]} r={0.24} color={c.clay} position={pos} scale={s}
      rotation={[mix(0, 0.62, end), (1 - fall) * -1.6 + mix(0, Math.PI * 2 + 0.14 * Math.sin((f - END) / 30), end) + gone * 1.5, mix(0, -0.08, end)]}>
      <group position-y={0.33}><Mark size={0.78} /></group>
    </Key>
  );
}

function viewAt(f) {
  const start = { pos: [0, 9.8, 12.8], look: [0, 2.35, -0.6] };
  const board = { pos: [1.5, 10.3, 10.7], look: [0, 1.6, 0.25] };
  const near = { pos: [-0.8, 10, 12.6], look: [0, 2.85, 1.0] };
  const last = { pos: [0, 8.2, 12.6], look: [0, 2.75, 0.8] };
  const steps = [[LAND - 4, 60, board], [PICK - 4, 60, near], [END, 56, last], [OUT - 8, 46, start]];
  let v = start;
  for (const [from, len, next] of steps) {
    const t = glide(f, from, len);
    v = { pos: mix3(v.pos, next.pos, t), look: mix3(v.look, next.look, t) };
  }
  // The landing shakes the floor for a moment.
  const shake = f >= LAND && f < LAND + 16 ? Math.sin((f - LAND) * 1.9) * (1 - (f - LAND) / 16) * 0.13 : 0;
  return { pos: [v.pos[0], v.pos[1] + shake, v.pos[2]], look: [v.look[0], v.look[1] + shake, v.look[2]] };
}

export function KnowFirst() {
  const f = useCurrentFrame();
  const on = (at, p) => project(viewAt(at), p);
  const over = (n, at) => on(at, [TILES[n].pos[0] + 0.3, TILES[n].pos[1] + 0.2, TILES[n].pos[2] + 0.35]);
  const path = [
    [0, [1010, 940]], [14, [1010, 940]],
    ...TABS.flatMap(([n, at]) => [[at - 3, over(n, at)], [at + 6, over(n, at)]]),
    [LAND + 10, [1060, 900]], [HIT - 6, on(HIT, [0.4, 0.5, 0.5])], [HIT + 14, on(HIT, [0.4, 0.5, 0.5])],
    [HIT + 60, [1070, 760]], [PICK - 34, [1070, 760]], [PICK - 5, on(PICK, [0.45, 0.4, PITCH + 0.45])], [PICK + 14, on(PICK, [0.45, 0.4, PITCH + 0.45])],
    [PICK + 60, [1120, 960]], [DO - 40, [1120, 960]], [DO - 5, [842, 800]], [DO + 26, [842, 800]],
    [END + 40, [1000, 940]], [LENGTH, [1010, 940]],
  ];
  const cta = go(f, END + 62, 24) * (1 - go(f, OUT - 12, 14));
  return (
    <Stage>
      <AbsoluteFill>
        <World view={viewAt(f)}>
          <Ring f={f} from={LAND} /><Ring f={f} from={HIT + 2} size={12} color={c.clay} />
          <Burst f={f} from={LAND} at={[0, 0.2, 0]} color={c.clay} n={22} power={1.25} />
          <Burst f={f} from={PICK + 4} at={place(TILES[RED].spot)} color={c.down} n={14} />
          {TILES.map((t, i) => <Tile key={t.name} tile={t} i={i} f={f} />)}
          <BigCard f={f} />
          <AerieKey f={f} />
        </World>
      </AbsoluteFill>
      {/* The first words are already there on frame 0: it is the still too. */}
      <Say lines={[["Every", "project,"], [["another tab.", c.clay]]]} from={-60} to={LAND - 10} />
      <Say lines={[["One", "press."], [["One look.", c.clay]]]} from={LAND + 8} to={PICK + 4} />
      <Say lines={[["And", "what", "to", "do"], [["first.", c.clay]]]} from={PICK + 16} to={END - 8} size={104} y={44} />
      <Say lines={[["Know", "what", "to"], ["fix", ["first.", c.clay]]]} from={END + 22} to={OUT - 8} />
      <Say lines={[["Every", "project,"], [["another tab.", c.clay]]]} from={OUT + 8} to={LENGTH + 60} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 56, textAlign: "center", opacity: cta, transform: `translateY(${(1 - cta) * 30}px)` }}>
        <span style={{ display: "inline-block", padding: "24px 46px", borderRadius: 60, background: c.ink, color: "#fff", fontSize: 44, fontWeight: 720, letterSpacing: -1 }}>Free for 3 projects. No card.</span>
      </div>
      <Arrow path={path} clicks={[...TABS.map(([, at]) => at), HIT, PICK, DO]} hide={f < OUT ? END + 6 : undefined} />
    </Stage>
  );
}
