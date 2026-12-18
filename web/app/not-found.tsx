import type { Metadata } from "next";
import Link from "next/link";

// Without this the 404 inherits the landing's title and canonical "/", so
// every dead URL would claim to be the home page.
export const metadata: Metadata = {
  title: "Page not found | Aerie",
  robots: { index: false, follow: true },
  alternates: { canonical: null },
};

export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 text-center">
      <div className="text-[13px] font-medium uppercase tracking-wider text-faint">
        404
      </div>
      <h1 className="mt-2 text-xl font-semibold text-ink">
        Nothing nesting here.
      </h1>
      <Link
        href="/"
        className="mt-5 inline-flex min-h-[44px] items-center rounded-lg border border-line bg-panel px-4 py-2 text-[13px] text-muted hover:border-accent-dim/60 hover:text-ink"
      >
        ← Back to overview
      </Link>
    </div>
  );
}
