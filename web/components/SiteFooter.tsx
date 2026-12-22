import Link from "next/link";
import { TOOLS, COMPARISONS, POSTS, GITHUB_URL } from "@/lib/site-nav";

// One footer for every page — landing, tools and comparisons. It carries the
// full internal link graph on purpose: every page linking to every other page
// is how a small site gets crawled thoroughly, and it is also the only way a
// visitor who landed on a calculator ever discovers the other two.
export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-line pt-10 sm:mt-32">
      <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[.1em] text-faint">
            Free tools
          </div>
          <ul className="mt-2 sm:mt-3 sm:space-y-2">
            {TOOLS.map((t) => (
              <li key={t.href}>
                <Link
                  href={t.href}
                  className="inline-block py-2.5 text-[13px] text-muted hover:text-ink sm:py-0"
                >
                  {t.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[.1em] text-faint">
            Compare
          </div>
          <ul className="mt-2 sm:mt-3 sm:space-y-2">
            {COMPARISONS.map((c) => (
              <li key={c.href}>
                <Link
                  href={c.href}
                  className="inline-block py-2.5 text-[13px] text-muted hover:text-ink sm:py-0"
                >
                  {c.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[.1em] text-faint">
            Writing
          </div>
          <ul className="mt-2 sm:mt-3 sm:space-y-2">
            {POSTS.slice(0, 3).map((p) => (
              <li key={p.href}>
                <Link
                  href={p.href}
                  className="inline-block py-2.5 text-[13px] leading-snug text-muted hover:text-ink sm:py-0"
                >
                  {p.label}
                </Link>
              </li>
            ))}
            <li>
              <Link
                href="/blog/"
                className="inline-block py-2.5 text-[13px] font-medium text-faint hover:text-ink sm:py-0"
              >
                All posts →
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[.1em] text-faint">
            Project
          </div>
          <ul className="mt-2 sm:mt-3 sm:space-y-2">
            <li>
              <Link href="/" className="inline-block py-2.5 text-[13px] text-muted hover:text-ink sm:py-0">
                Dashboard
              </Link>
            </li>
            <li>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block py-2.5 text-[13px] text-muted hover:text-ink sm:py-0"
              >
                Source on GitHub ↗
              </a>
            </li>
            <li>
              <a
                href={`${GITHUB_URL}/blob/main/LICENSE`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block py-2.5 text-[13px] text-muted hover:text-ink sm:py-0"
              >
                AGPL-3.0 licence ↗
              </a>
            </li>
          </ul>
        </div>
      </div>

      <p className="mx-auto mt-10 max-w-md text-center text-[11.5px] leading-relaxed text-faint">
        Aerie reads your Google data directly in your browser and never writes
        to it. The Google token that can read your projects stays in the browser.
        The hosted version sends a token that only says who you are, and stores
        your email, your plan and how many AI analyses you used. Its included AI
        analyst sends the project summary you ask about to Google&apos;s Gemini.
        Self-hosted builds contact no server of ours.
      </p>

      <p className="mt-5 pb-10 text-center text-[11px] text-faint">
        © {new Date().getFullYear()} Aerie · AGPL-3.0 · built for people with
        more than one Firebase project
      </p>
    </footer>
  );
}
