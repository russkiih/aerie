// The app's own look (web/tailwind.config.ts), drawn at twice the phone size.
import { useEffect, useState } from "react";
import { AbsoluteFill, continueRender, delayRender, Easing, interpolate, staticFile, useCurrentFrame } from "remotion";

export const c = {
  paper: "#1b1917", panel: "#221f1c", panel2: "#2a2621", inset: "#1c1916", line: "#322d27", line2: "#2c2721", line3: "#3a342d",
  ink: "#f5f0e8", muted: "#b3a89b", faint: "#8a8176", accent: "#d97757", ok: "#7fb896", down: "#ee7a6d",
};
export const SANS = '"Hanken Grotesk", sans-serif';

const faces = [["Hanken Grotesk", "hanken-grotesk-v12-latin.woff2", "400 700"]];
export function Stage({ children, end }) {
  const [handle] = useState(() => delayRender("fonts"));
  useEffect(() => {
    Promise.all(faces.map(async ([family, file, weight]) => {
      const face = new FontFace(family, `url(${staticFile(file)})`, { weight });
      document.fonts.add(await face.load());
    })).then(() => continueRender(handle));
  }, [handle]);
  const f = useCurrentFrame();
  // Fades out and in at the ends, so the loop has no hard cut.
  const opacity = interpolate(f, [0, 10, end - 12, end - 1], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ background: c.paper, fontFamily: SANS, color: c.ink }}>
      <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}

const ease = { easing: Easing.bezier(0.16, 1, 0.3, 1), extrapolateLeft: "clamp", extrapolateRight: "clamp" };
export const at = (f, from, len = 18) => interpolate(f, [from, from + len], [0, 1], ease);

export function Rise({ from, children, style, y = 22 }) {
  const t = at(useCurrentFrame(), from);
  return <div style={{ opacity: t, transform: `translateY(${(1 - t) * y}px)`, ...style }}>{children}</div>;
}

export const Label = ({ children }) => (
  <div style={{ fontSize: 21, fontWeight: 600, letterSpacing: 2.4, textTransform: "uppercase", color: c.faint }}>{children}</div>
);

export function Card({ children, style }) {
  return (
    <div style={{ background: `linear-gradient(180deg, ${c.panel}, ${c.inset})`, border: `2px solid ${c.line}`, borderRadius: 36, padding: 36, ...style }}>
      {children}
    </div>
  );
}

export function Badge({ kind }) {
  const [text, color, bg] = { down: ["▼ Down", c.down, "rgba(224,95,85,.18)"], up: ["▲ Up", c.ok, "rgba(127,184,150,.16)"], steady: ["Steady", c.muted, c.panel2] }[kind];
  return <div style={{ flexShrink: 0, height: 42, lineHeight: "42px", padding: "0 18px", borderRadius: 21, fontSize: 22, fontWeight: 600, color, background: bg }}>{text}</div>;
}

export function Advice({ title, children, press = 0 }) {
  return (
    <div style={{ background: `rgba(217,119,87,${0.1 + press * 0.12})`, border: "2px solid rgba(217,119,87,.4)", borderRadius: 26, padding: "24px 28px", transform: `scale(${1 - press * 0.02})` }}>
      <div style={{ fontSize: 24, fontWeight: 600, color: c.accent }}>{title}</div>
      <div style={{ fontSize: 30, lineHeight: 1.4, marginTop: 6 }}>{children}</div>
    </div>
  );
}

/** A fingertip that arrives, presses at `when` and leaves. */
export function Tap({ x, y, when }) {
  const f = useCurrentFrame();
  const show = interpolate(f, [when - 22, when - 10, when + 8, when + 20], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const move = at(f, when - 24, 20);
  const ring = interpolate(f, [when, when + 16], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", left: x + (1 - move) * 50, top: y + (1 - move) * 90, opacity: show }}>
      <div style={{ position: "absolute", left: -29, top: -29, width: 58, height: 58, borderRadius: 29, background: "rgba(245,240,232,.38)", border: "3px solid rgba(245,240,232,.85)", transform: `scale(${f >= when && f < when + 6 ? 0.85 : 1})` }} />
      <div style={{ position: "absolute", left: -29, top: -29, width: 58, height: 58, borderRadius: 29, border: "3px solid rgba(245,240,232,.7)", opacity: f >= when ? 1 - ring : 0, transform: `scale(${1 + ring * 1.3})` }} />
    </div>
  );
}
export const pressed = (f, when) => interpolate(f, [when - 2, when, when + 5, when + 9], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
