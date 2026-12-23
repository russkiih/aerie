import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Advice, at, Badge, c, Card, Label, pressed, Rise, Stage, Tap } from "./ui.jsx";

const rows = [
  ["Paper Kites", "Visits are down 57%: 179 this week, against 420 in a normal week.", "down"],
  ["Sample Tools", "Visits are up 65%: 560 this week, against 340 in a normal week.", "up"],
  ["Blue Lantern", "A normal number of visits: 480, against the usual 480.", "steady"],
];
const ADVICE = "Check “reddit.com”: did a link, post, ad or ranking there change this week?";
// Starts complete: whoever glances at the page sees the whole summary at once.
const TAP = 140;

function Estate() {
  const f = useCurrentFrame();
  return (
    <Card style={{ position: "absolute", left: 28, right: 28, top: 28, bottom: 28 }}>
      <Label>What happened and what to do</Label>
      <Rise from={-20} style={{ fontSize: 38, fontWeight: 600, lineHeight: 1.26, letterSpacing: -0.6, marginTop: 18 }}>
        Paper Kites is down; Sample Tools is up against a normal week.
      </Rise>
      <Rise from={-20} style={{ marginTop: 24 }}>
        <Advice title="Do this first: Paper Kites" press={pressed(f, TAP)}>{ADVICE}</Advice>
      </Rise>
      <div style={{ marginTop: 10 }}>
        {rows.map(([name, text, kind], i) => (
          <Rise key={name} from={-20}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 20, padding: "20px 0", borderBottom: i < 2 ? `2px solid ${c.line2}` : "none" }}>
              <div>
                <div style={{ fontSize: 28, fontWeight: 600 }}>{name}</div>
                <div style={{ fontSize: 25, lineHeight: 1.35, color: c.muted, marginTop: 2 }}>{text}</div>
              </div>
              <Badge kind={kind} />
            </div>
          </Rise>
        ))}
      </div>
    </Card>
  );
}

function Project() {
  const f = useCurrentFrame();
  const bars = [["reddit.com", 60, 300], ["google", 74, 75], ["(direct)", 45, 45]];
  return (
    <Card style={{ position: "absolute", left: 28, right: 28, top: 28, bottom: 28, borderColor: c.line3 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 38, fontWeight: 600, letterSpacing: -0.6 }}>Paper Kites</div>
        <Badge kind="down" />
      </div>
      <div style={{ fontSize: 32, fontWeight: 600, lineHeight: 1.3, marginTop: 22 }}>Visits are down 57%: 179 this week, against 420 in a normal week.</div>
      <Rise from={TAP + 26} style={{ fontSize: 27, lineHeight: 1.42, color: c.muted, marginTop: 18 }}>
        Most of the change (100%) is in visits from “reddit.com”: 60 this week, normally 300.
      </Rise>
      <Rise from={TAP + 44} style={{ marginTop: 26 }}>
        <Advice title="Do this next">{ADVICE}</Advice>
      </Rise>
      <Rise from={TAP + 62} style={{ marginTop: 30 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 23, color: c.faint }}><span>Sources</span><span>This week / normal</span></div>
        {bars.map(([name, now, normal]) => (
          <div key={name} style={{ marginTop: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 26 }}><span>{name}</span><span style={{ color: c.muted }}><b style={{ color: c.ink, fontWeight: 600 }}>{now}</b> / {normal}</span></div>
            <div style={{ position: "relative", height: 12, borderRadius: 6, background: c.panel2, marginTop: 8, overflow: "hidden" }}>
              <div style={{ position: "absolute", height: 12, borderRadius: 6, width: `${(normal / 300) * 100}%`, background: "#4a4239" }} />
              <div style={{ position: "absolute", height: 12, borderRadius: 6, width: `${(now / 300) * 100 * at(f, TAP + 66, 26)}%`, background: now < normal / 2 ? c.accent : c.faint }} />
            </div>
          </div>
        ))}
      </Rise>
    </Card>
  );
}

export function WhatHappened() {
  const f = useCurrentFrame();
  const t = at(f, TAP + 8, 20);
  return (
    <Stage end={300}>
      <AbsoluteFill style={{ opacity: 1 - t * 0.9, transform: `scale(${1 - t * 0.04})` }}><Estate /></AbsoluteFill>
      {f >= TAP + 8 && <AbsoluteFill style={{ opacity: t, transform: `translateY(${(1 - t) * 120}px)` }}><Project /></AbsoluteFill>}
      <Tap x={470} y={318} when={TAP} />
    </Stage>
  );
}
