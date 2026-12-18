import autopilotRaw from "./blog-autopilot.json";
// Single source of truth for site-wide navigation.
//
// The footer, the tool cross-links and the comparison cross-links all read
// from here, so adding a page means editing one list and it appears
// everywhere. Every internal link also has to exist in web/public/sitemap.xml
// — a page nothing links to is a page Google is slow to find, and a sitemap
// entry with no inbound link is a weak signal.

export type NavItem = {
  href: string;
  label: string;
  /** Shown on cross-link cards; omitted in the compact footer. */
  blurb?: string;
};

export const TOOLS: NavItem[] = [
  {
    href: "/tools/firebase-pricing-calculator/",
    label: "Firebase Pricing Calculator",
    blurb: "Estimate a monthly Blaze bill, line by line, free tier subtracted.",
  },
  {
    href: "/tools/firestore-cost-estimator/",
    label: "Firestore Cost Estimator",
    blurb: "nam5 vs us-central1, side by side. Multi-region costs exactly 2x.",
  },
  {
    href: "/tools/firebase-free-tier-checker/",
    label: "Free Tier Limits Checker",
    blurb: "Check every Spark limit before Google forces you onto Blaze.",
  },
];

export const COMPARISONS: NavItem[] = [
  {
    href: "/compare/firebase-console/",
    label: "vs Firebase Console",
    blurb: "The official console, and the one question it cannot answer.",
  },
  {
    href: "/compare/firefoo/",
    label: "vs Firefoo",
    blurb: "Editing Firestore data vs seeing across projects.",
  },
  {
    href: "/compare/databeam/",
    label: "vs Databeam",
    blurb: "Mobile project switching vs projects side by side.",
  },
  {
    href: "/compare/flame-shield/",
    label: "vs Flame Shield",
    blurb: "A spend kill switch vs knowing which project is drifting.",
  },
];

export type Post = NavItem & {
  blurb: string;
  /** ISO date — feeds <time datetime> and BlogPosting.datePublished. */
  published: string;
  publishedLabel: string;
  readingMinutes?: number;
  /** Optional 1200x630 hero / social card (Blogkeeping `coverImage` frontmatter). */
  coverImage?: string;
  /** ISO date of the last refresh (Blogkeeping `updatedDate`), set only when it differs from `published`. */
  updated?: string;
  updatedLabel?: string;
  /** Plain-text copy of the post's visible FAQ section; feeds FAQPage JSON-LD. */
  faq?: { question: string; answer: string }[];
};

// Posts are ordered newest first; the blog index and the "keep reading"
// cards both read this order. Each post exists to answer one informational
// question and hand the reader the tool that answers it for their own numbers.
const STATIC_POSTS: Post[] = [
  {
    href: "/blog/firebase-spending-limit/",
    label: "Firebase has no spending limit. Here's the closest you can get.",
    blurb:
      "Budget alerts don't stop anything, and the data they fire on lags real usage. What a budget can and cannot do, and the documented kill-switch pattern for people who need a hard stop.",
    published: "2026-08-27",
    publishedLabel: "27 August 2026",
    readingMinutes: 6,
  },
  {
    href: "/blog/firebase-free-tier-how-many-users/",
    label: "How many users can the Firebase free tier handle?",
    blurb:
      "The quotas are per operation, not per user — so the honest answer runs from about a hundred daily users to a few thousand, and the arithmetic below places your app inside that range.",
    published: "2026-08-27",
    publishedLabel: "27 August 2026",
    readingMinutes: 5,
  },
  {
    href: "/blog/reduce-firestore-reads/",
    label: "How to reduce Firestore reads",
    blurb:
      "Six patterns that cut real bills — result limits, listeners instead of polling, offline persistence, aggregation queries and counter documents — each priced at Google's published rates.",
    published: "2026-08-27",
    publishedLabel: "27 August 2026",
    readingMinutes: 7,
  },
  {
    href: "/blog/why-is-my-firebase-bill-so-high/",
    label: "Why is my Firebase bill so high?",
    blurb:
      "The five billing rules that produce almost every surprise Firestore invoice — including the two that charge you for reads you never made.",
    published: "2026-07-24",
    publishedLabel: "24 July 2026",
    readingMinutes: 7,
  },
  {
    href: "/blog/firestore-multi-region-costs-double/",
    label: "Firestore multi-region costs exactly double. Most people never chose it.",
    blurb:
      "nam5 bills at twice us-central1 for every read, write and delete — and the choice is made once, at project creation, in a dropdown most developers skim.",
    published: "2026-07-24",
    publishedLabel: "24 July 2026",
    readingMinutes: 5,
    updated: "2026-12-18",
    updatedLabel: "18 December 2026",
  },
  {
    href: "/blog/firebase-spark-vs-blaze/",
    label: "Spark vs Blaze: what actually forces the upgrade",
    blurb:
      "It is rarely the quota you were watching. A walk through every Spark limit, and the one that pushes most projects onto Blaze before they outgrow anything.",
    published: "2026-07-24",
    publishedLabel: "24 July 2026",
    readingMinutes: 6,
    updated: "2026-12-18",
    updatedLabel: "18 December 2026",
  },
  {
    href: "/blog/monitor-multiple-firebase-projects/",
    label: "How to monitor multiple Firebase projects",
    blurb:
      "The console is scoped to one project by design. Here are the four approaches people actually use, and what each one costs in time or money.",
    published: "2026-07-24",
    publishedLabel: "24 July 2026",
    readingMinutes: 6,
  },
];

export const GITHUB_URL = "https://github.com/russkiih/aerie";

// Posts published by the Blog Autopilot (content/autopilot/*.md → blog-autopilot.json on prebuild),
// newest first, ahead of the hand-written posts. See app/blog/[slug]/page.tsx.
const AUTOPILOT_POSTS: Post[] = (autopilotRaw as (Post & { slug: string; html: string })[]).map(
  ({ href, label, blurb, published, publishedLabel, readingMinutes, updated, updatedLabel }) => ({ href, label, blurb, published, publishedLabel, readingMinutes, updated, updatedLabel }),
);
export const POSTS: Post[] = [...AUTOPILOT_POSTS, ...STATIC_POSTS];
