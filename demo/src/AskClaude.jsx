import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { Advice, at, c, Card, Label, pressed, Rise, Stage, Tap } from "./ui.jsx";

const COPY = 62, SWITCH = 104, PASTE = 116, SEND = 140, ANSWER = 160;
const answer = [
  ["What changed", "Paper Kites lost 241 of its usual 420 weekly visits. Almost all of that is reddit.com: 300 down to 60."],
  ["Likely reason (a guess)", "A post or link there stopped bringing people. Google and direct visits held steady."],
  ["Do first", "Find the post or link that brought them. If it is gone or has faded, share something new."],
];

function Aerie() {
  const f = useCurrentFrame();
  const copied = f >= COPY + 4 && f < 340;
  return (
    <Card style={{ position: "absolute", left: 28, right: 28, top: 120 }}>
      <Label>What happened and what to do</Label>
      <div style={{ fontSize: 38, fontWeight: 600, lineHeight: 1.26, letterSpacing: -0.6, margin: "18px 0 24px" }}>Paper Kites is down; Sample Tools is up against a normal week.</div>
      <Advice title="Do this first: Paper Kites">Check “reddit.com”: did a link, post, ad or ranking there change this week?</Advice>
      <div style={{ display: "flex", alignItems: "center", gap: 24, marginTop: 36 }}>
        <div style={{ flexShrink: 0, whiteSpace: "nowrap", fontSize: 28, fontWeight: 600, padding: "18px 30px", borderRadius: 20, border: `2px solid ${c.line3}`, background: `rgba(245,240,232,${0.04 + pressed(f, COPY) * 0.12})`, transform: `scale(${1 - pressed(f, COPY) * 0.04})` }}>Ask Claude</div>
        {copied
          ? <Rise from={COPY + 4} y={10} style={{ fontSize: 27, fontWeight: 500, color: c.ok }}>Copied. Paste it into Claude</Rise>
          : <div style={{ fontSize: 25, lineHeight: 1.3, color: c.faint }}>Copies these numbers, pages and sources.</div>}
      </div>
    </Card>
  );
}

function Chat() {
  const f = useCurrentFrame();
  const sent = f >= SEND;
  let budget = Math.max(0, (f - ANSWER) * 2.4);
  const typed = answer.map(([h, text]) => {
    const n = Math.min(text.length, Math.floor(budget));
    const on = budget > 0;
    budget -= text.length + 12;
    return [h, text.slice(0, n), text.slice(n), on];
  });
  const paste = (
    <div style={{ background: c.panel2, border: `2px solid ${c.line3}`, borderRadius: 24, padding: "20px 26px" }}>
      <div style={{ fontSize: 26, lineHeight: 1.35 }}>You are my growth analyst. Below is my own website analytics from Aerie…</div>
      <div style={{ fontSize: 25, color: c.faint, marginTop: 8 }}>Pasted from Aerie · 3 projects</div>
    </div>
  );
  return (
    <AbsoluteFill style={{ background: c.paper, padding: "40px 40px 34px" }}>
      <div style={{ fontSize: 27, fontWeight: 600, color: c.muted, textAlign: "center" }}>Your Claude chat</div>
      {sent && <Rise from={SEND} style={{ marginTop: 26, marginLeft: 70 }}>{paste}</Rise>}
      {sent && f < ANSWER && <div style={{ fontSize: 27, color: c.faint, marginTop: 34 }}>Thinking{".".repeat(1 + (Math.floor(f / 7) % 3))}</div>}
      {f >= ANSWER && (
        <div style={{ marginTop: 32 }}>
          {typed.map(([h, a, rest, on]) => (
            <div key={h} style={{ marginBottom: 24, opacity: on ? 1 : 0 }}>
              <div style={{ fontSize: 24, fontWeight: 600, color: c.accent }}>{h}</div>
              <div style={{ fontSize: 30, lineHeight: 1.4, marginTop: 4 }}>{a}<span style={{ opacity: 0 }}>{rest}</span></div>
            </div>
          ))}
        </div>
      )}
      <div style={{ position: "absolute", left: 40, right: 40, bottom: 34 }}>
        {!sent ? (
          <div style={{ border: `2px solid ${c.line3}`, borderRadius: 30, background: c.panel, padding: 22, minHeight: 88 }}>
            {f >= PASTE ? <Rise from={PASTE} y={8}>{paste}</Rise> : <div style={{ fontSize: 28, color: c.faint, padding: "4px 6px" }}>Paste here</div>}
          </div>
        ) : (
          <div style={{ fontSize: 27, color: c.muted, textAlign: "center", opacity: interpolate(f, [ANSWER, ANSWER + 15], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) }}>
            Example with invented numbers. Yours will differ.
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}

export function AskClaude() {
  const f = useCurrentFrame();
  // The first screen comes back at the end, so the loop has no cut.
  const t = at(f, SWITCH, 22) - at(f, 366, 22);
  return (
    <Stage>
      {t < 1 && <AbsoluteFill style={{ transform: `translateX(${-t * 220}px)`, opacity: 1 - t }}><Aerie /></AbsoluteFill>}
      {f >= SWITCH && <AbsoluteFill style={{ transform: `translateX(${(1 - t) * 720}px)` }}><Chat /></AbsoluteFill>}
      <Tap x={150} y={592} when={COPY} />
    </Stage>
  );
}
