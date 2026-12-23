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
  const sources = [["reddit.com", 60, 300], ["google", 74, 75], ["(direct)", 45, 45]];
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
        {[["Sources", "This week", "Normal"], ...sources].map(([name, now, normal], i) => (
          <div key={name} style={{ display: "flex", fontSize: i ? 27 : 24, color: i ? c.ink : c.faint, padding: "13px 0", borderTop: i ? `2px solid ${c.line2}` : "none" }}>
            <span style={{ flex: 1 }}>{name}</span>
            <span style={{ width: 130, textAlign: "right", fontWeight: i ? 600 : 400, color: i === 1 ? c.accent : undefined }}>{now}</span>
            <span style={{ width: 130, textAlign: "right", color: i ? c.muted : undefined }}>{normal}</span>
          </div>
        ))}
      </Rise>
    </Card>
  );
}

export function WhatHappened() {
  const f = useCurrentFrame();
  // The first screen comes back at the end, so the loop has no cut.
  const t = at(f, TAP + 8, 20) - at(f, 278, 20);
  return (
    <Stage>
      <AbsoluteFill style={{ opacity: 1 - t * 0.9, transform: `scale(${1 - t * 0.04})` }}><Estate /></AbsoluteFill>
      {f >= TAP + 8 && <AbsoluteFill style={{ transform: `translateY(${(1 - t) * 900}px)` }}><Project /></AbsoluteFill>}
      <Tap x={470} y={318} when={TAP} />
    </Stage>
  );
}
