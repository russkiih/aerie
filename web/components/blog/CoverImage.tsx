"use client";

import { useState } from "react";

// Post cover from the Blog Autopilot. The image lives on a third-party host;
// if it 404s, drop it rather than leave a broken-image box above the post.
export function CoverImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // Plain <img>: the site is a static export with unoptimized images.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      width={1200}
      height={630}
      loading="eager"
      decoding="async"
      onError={() => setFailed(true)}
      ref={(el) => {
        // An error that fired before hydration never reaches onError.
        if (el && el.complete && el.naturalWidth === 0) setFailed(true);
      }}
      className="mt-8 block aspect-[1200/630] h-auto w-full rounded-[13px] border border-line bg-panel object-cover"
    />
  );
}
