"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A short silent demo clip. The still image is all that loads at first; the
 * video is fetched and played once it is on screen. People who ask for less
 * motion, or to save data, keep the still image and can press Play.
 */
export default function Clip({
  name,
  label,
  caption,
}: {
  name: string;
  label: string;
  caption: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  // What the visitor last pressed wins over scrolling.
  const wanted = useRef<boolean | null>(null);

  useEffect(() => {
    const el = video.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    // React does not write this attribute, and Safari needs it to autoplay.
    el.muted = true;
    const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || saveData;
    // The first frame hands over to the film without a jump. Without the film,
    // a later frame says more.
    if (still) el.poster = `/clips/${name}-still.webp`;
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) el.pause();
        else if (wanted.current ?? !still) el.play().catch(() => {});
      },
      { threshold: 0.35 }
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [name]);

  function toggle() {
    const el = video.current;
    if (!el) return;
    wanted.current = el.paused;
    // A pause that comes before the first frame also ends up here: not a fault.
    // A clip that failed once stays failed until it is loaded again.
    if (el.error) el.load();
    if (el.paused) el.play().catch((e) => setFailed(e?.name !== "AbortError"));
    else el.pause();
  }

  return (
    <figure className="mx-auto w-full max-w-[600px]">
      <div className="relative overflow-hidden rounded-[22px] border border-line3 bg-paper shadow-pop">
        <video
          ref={video}
          src={`/clips/${name}.mp4`}
          poster={`/clips/${name}.webp`}
          width={1200}
          height={1000}
          muted
          loop
          playsInline
          preload="none"
          aria-label={label}
          onClick={toggle}
          onPlaying={() => setFailed(false)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          className="block h-auto w-full cursor-pointer"
        />
      </div>
      <figcaption className="relative mt-2 flex items-center justify-between gap-3 text-[12.5px] leading-snug text-muted">
        <span role="status">{failed ? "The clip could not be played. Check your connection and try again." : caption}</span>
        <button
          type="button"
          onClick={toggle}
          className="min-h-[40px] shrink-0 rounded-[10px] px-3 font-medium text-ink hover:bg-panel2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {playing ? "Pause" : "Play"}
          <span className="sr-only"> the demo</span>
        </button>
      </figcaption>
    </figure>
  );
}
