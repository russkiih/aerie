// Shared pieces of the films: type that snaps in, an arrow, 3D keys and light.
import { useEffect, useMemo, useState } from "react";
import { ThreeCanvas } from "@remotion/three";
import { useThree } from "@react-three/fiber";
import { AbsoluteFill, continueRender, delayRender, Easing, interpolate, spring, staticFile, useCurrentFrame } from "remotion";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export const W = 1200, H = 1000, FPS = 60;
export const c = {
  bg: "#f7ddcf", bgHi: "#fdeee5", ink: "#1f1712", soft: "#7a6457", clay: "#d95f35", clayDeep: "#b94c26",
  up: "#2f9e6b", down: "#d8402f", white: "#fffaf6", shade: "#c98a6c",
};
export const FONT = "Hanken Grotesk Variable";
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" };
export const mix = (a, b, t) => a + (b - a) * t;
export const mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
/** 0 to 1, fast then settling. */
export const go = (f, from, len = 30) => interpolate(f, [from, from + len], [0, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) });
/** 0 to 1, slow at both ends: cameras. */
export const glide = (f, from, len) => interpolate(f, [from, from + len], [0, 1], { ...clamp, easing: Easing.bezier(0.65, 0, 0.2, 1) });
/** 0 to 1 with a small overshoot. */
export const pop = (f, from, damping = 13, stiffness = 170) => (f < from ? 0 : spring({ frame: f - from, fps: FPS, config: { damping, stiffness, mass: 0.8 } }));
/** A short push down and back. */
export const press = (f, at, len = 16) => (f < at || f > at + len ? 0 : Math.sin(((f - at) / len) * Math.PI));

export function Stage({ children, font = `${FONT}.woff2` }) {
  const [ready, setReady] = useState(false);
  const [handle] = useState(() => delayRender("font"));
  useEffect(() => {
    new FontFace(FONT, `url(${staticFile(font)})`, { weight: "100 900" }).load().then((face) => {
      document.fonts.add(face);
      setReady(true);
      continueRender(handle);
    });
  }, [handle, font]);
  return (
    <AbsoluteFill style={{ background: `radial-gradient(90% 80% at 50% 30%, ${c.bgHi}, ${c.bg})`, fontFamily: `"${FONT}"`, color: c.ink }}>
      {ready && children}
    </AbsoluteFill>
  );
}

/** Lines of words. Each word snaps up out of a blur; they leave together. A word can be [text, color]. */
export function Say({ lines, from, to, size = 118, y = 70, gap = 3 }) {
  const f = useCurrentFrame();
  if (f < from - 1 || f > to + 12) return null;
  const out = go(f, to, 12);
  let n = 0;
  return (
    <div style={{ position: "absolute", top: y, width: "100%", textAlign: "center", fontSize: size, fontWeight: 820, letterSpacing: size * -0.045, lineHeight: 1.0, opacity: 1 - out, filter: `blur(${out * 14}px)`, transform: `translateY(${out * -36}px)` }}>
      {lines.map((line, i) => (
        <div key={i}>
          {line.map((w, j) => {
            const [text, color] = Array.isArray(w) ? w : [w];
            const t = go(f, from + n++ * gap, 20);
            return (
              <span key={j} style={{ display: "inline-block", color, marginRight: j < line.length - 1 ? size * 0.24 : 0, opacity: t, filter: t < 1 ? `blur(${(1 - t) * 16}px)` : undefined, transform: `translateY(${(1 - t) * size * 0.45}px)` }}>
                {text}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The arrow. `path` is [frame, [x, y]] in pixels, `clicks` the frames it presses. */
export function Arrow({ path, clicks, hide, scale = 1 }) {
  const f = useCurrentFrame();
  let i = 0;
  while (i < path.length - 2 && f >= path[i + 1][0]) i++;
  const [[f0, p0], [f1, p1]] = [path[i], path[Math.min(i + 1, path.length - 1)]];
  const t = f1 === f0 ? 1 : interpolate(f, [f0, f1], [0, 1], { ...clamp, easing: Easing.bezier(0.5, 0, 0.12, 1) });
  // A hand moves in a slight curve, not along a ruler.
  const bend = Math.sin(t * Math.PI) * Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * 0.09;
  const x = mix(p0[0], p1[0], t) + bend, y = mix(p0[1], p1[1], t) - bend;
  const down = Math.max(0, ...clicks.map((k) => press(f, k - 6, 16)));
  return (
    <>
      {clicks.map((k) => {
        const r = go(f, k, 26);
        return f >= k && r < 1 ? (
          <div key={k} style={{ position: "absolute", left: x, top: y, width: 150, height: 150, margin: -75, borderRadius: "50%", border: `7px solid ${c.ink}`, opacity: (1 - r) * 0.7, transform: `scale(${0.15 + r * 0.95})` }} />
        ) : null;
      })}
      <svg width={92 * scale} height={92 * scale} viewBox="0 0 24 24" style={{ position: "absolute", left: x - 14, top: y - 10, opacity: hide ? 1 - go(f, hide, 14) : 1, transformOrigin: "15% 12%", transform: `scale(${1 - down * 0.2}) rotate(${down * -7}deg)`, filter: "drop-shadow(0 9px 9px rgba(60,20,5,.38))" }}>
        <path d="M4 2.6 L4 19.2 L8.6 15.3 L11.6 21.8 L14.7 20.4 L11.8 14.1 L18 13.6 Z" fill={c.ink} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </>
  );
}

// ── 3D ──────────────────────────────────────────────────────────────────────

/** A camera from { pos, look, fov }; the same one places the arrow on screen. */
export function cameraAt({ pos, look, fov = 32 }) {
  const cam = new THREE.PerspectiveCamera(fov, W / H, 0.1, 120);
  cam.position.set(...pos);
  cam.lookAt(...look);
  cam.updateMatrixWorld();
  return cam;
}
export function project(view, point) {
  const v = new THREE.Vector3(...point).project(cameraAt(view));
  return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
}

function Rig({ view }) {
  const { camera, gl, scene } = useThree();
  useMemo(() => {
    const pm = new THREE.PMREMGenerator(gl);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.42;
  }, [gl, scene]);
  camera.fov = view.fov || 32;
  camera.position.set(...view.pos);
  camera.lookAt(...view.look);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return null;
}

export function World({ view, children }) {
  return (
    <ThreeCanvas width={W} height={H} flat shadows={{ type: THREE.PCFSoftShadowMap }} gl={{ antialias: true, alpha: true }}>
      <Rig view={view} />
      <ambientLight intensity={0.42} />
      <directionalLight position={[-5, 14, 5]} intensity={1.75} castShadow shadow-mapSize={[2048, 2048]} shadow-radius={5} shadow-bias={-0.0004} shadow-normalBias={0.03} shadow-camera-left={-12} shadow-camera-right={12} shadow-camera-top={12} shadow-camera-bottom={-12} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[80, 80]} />
        <shadowMaterial color={c.clayDeep} opacity={0.3} />
      </mesh>
      {children}
    </ThreeCanvas>
  );
}

/** Text and shapes drawn once on a canvas, used as the face of a key. */
export function useFace(w, h, draw, deps = []) {
  return useMemo(() => {
    const el = document.createElement("canvas");
    [el.width, el.height] = [w, h];
    const g = el.getContext("2d");
    const type = (text, x, y, size, color, weight = 700, align = "left") => {
      g.font = `${weight} ${size}px "${FONT}"`;
      g.letterSpacing = `${-size * 0.025}px`;
      g.fillStyle = color;
      g.textAlign = align;
      g.fillText(text, x, y);
    };
    const box = (x, y, bw, bh, r, fill) => {
      g.beginPath();
      g.roundRect(x, y, bw, bh, r);
      g.fillStyle = fill;
      g.fill();
    };
    draw({ g, type, box, w, h });
    const t = new THREE.CanvasTexture(el);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 16;
    t.generateMipmaps = true;
    return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

const geometries = new Map();
function slab(w, h, d, r) {
  const k = [w, h, d, r].join();
  if (!geometries.has(k)) geometries.set(k, new RoundedBoxGeometry(w, h, d, 8, r));
  return geometries.get(k);
}

/** A glossy key lying flat; `face` is what is printed on top. */
export function Key({ size = [2, 0.42, 2], r = 0.17, color, face, inset = 0.1, children, ...rest }) {
  const [w, h, d] = size;
  return (
    <group {...rest}>
      <mesh geometry={slab(w, h, d, r)} castShadow receiveShadow>
        <meshPhysicalMaterial color={color} roughness={0.38} clearcoat={0.55} clearcoatRoughness={0.25} />
      </mesh>
      {face && (
        <mesh rotation-x={-Math.PI / 2} position-y={h / 2 + 0.004}>
          <planeGeometry args={[w - inset, d - inset]} />
          <meshBasicMaterial map={face} transparent toneMapped={false} />
        </mesh>
      )}
      {children}
    </group>
  );
}

// The Aerie mark (web/components/ui.tsx) as a round, solid line.
const PEAK = [[3, 20], [10, 6], [13.5, 13], [16, 9], [21, 20]].map(([x, y]) => [(x - 12) / 12, (y - 13) / 12]);
export function Mark({ size = 1, color = c.white, thick = 0.085 }) {
  return (
    <group scale={size}>
      {PEAK.map(([x, z], i) => {
        const [x2, z2] = PEAK[(i + 1) % PEAK.length];
        const len = Math.hypot(x2 - x, z2 - z);
        return (
          <group key={i}>
            <mesh position={[x, 0, z]} castShadow>
              <sphereGeometry args={[thick, 24, 24]} />
              <meshPhysicalMaterial color={color} roughness={0.3} clearcoat={0.6} />
            </mesh>
            <group position={[(x + x2) / 2, 0, (z + z2) / 2]} rotation-y={-Math.atan2(z2 - z, x2 - x)}>
              <mesh rotation-z={Math.PI / 2} castShadow>
                <cylinderGeometry args={[thick, thick, len, 24]} />
                <meshPhysicalMaterial color={color} roughness={0.3} clearcoat={0.6} />
              </mesh>
            </group>
          </group>
        );
      })}
    </group>
  );
}

export function Ring({ f, from, at = [0, 0, 0], size = 9, color = "#ffffff" }) {
  const t = go(f, from, 46);
  if (f < from || t >= 0.995) return null;
  return (
    <mesh rotation-x={-Math.PI / 2} position={[at[0], 0.02, at[2]]} scale={0.5 + t * size}>
      <ringGeometry args={[0.86, 1, 96]} />
      <meshBasicMaterial color={color} transparent opacity={(1 - t) * 0.9} toneMapped={false} />
    </mesh>
  );
}

/** Little beads thrown up from a point. */
export function Burst({ f, from, at, color, n = 16, power = 1 }) {
  const t = (f - from) / FPS;
  if (t < 0 || t > 0.75) return null;
  return Array.from({ length: n }, (_, i) => {
    const a = i * 2.399, v = (1.6 + ((i * 37) % 10) / 6) * power, up = (4.2 + ((i * 53) % 10) / 4) * power;
    const y = at[1] + up * t - 7.5 * t * t;
    return y < 0 ? null : (
      <mesh key={i} position={[at[0] + Math.cos(a) * v * t, y, at[2] + Math.sin(a) * v * t]} scale={(1 - t / 0.75) * 0.1} castShadow>
        <sphereGeometry args={[1, 16, 16]} />
        <meshPhysicalMaterial color={color} roughness={0.3} clearcoat={0.5} />
      </mesh>
    );
  });
}
