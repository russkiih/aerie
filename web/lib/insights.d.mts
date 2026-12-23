export const WEEK_DAYS: 7;
export const BASE_WEEKS: 4;
export const FUNNEL_DAYS: 28;
export const MIN_VISITS: number;
export const MIN_STEP: number;
export const FUNNEL_EVENTS: Record<"signup" | "activation" | "paid", string[]>;

export type DimensionKey = "source" | "page" | "country" | "device";
export type StepKey = "visit" | "signup" | "activation" | "paid";

export interface FunnelStep {
  key: StepKey;
  label: string;
  /** People who did this in the last 28 days. null = not tracked. */
  users: number | null;
  previous: number | null;
  /** YYYYMMDD when tracking of this step clearly began inside the window. */
  since?: string | null;
  /** A stand-in (an email left, a booking): shown, never part of a rate. */
  near?: boolean;
  /** YYYYMMDD the owner marked as the first correct day, while it still matters. */
  correctFrom?: string | null;
  event: string | null;
  /** missing = no such event; unread = the answer was incomplete. */
  from: "analytics" | "auth" | "missing" | "unread";
}
export interface SourceRow {
  source: string;
  visit: number;
  /** About how many of these look automated. null = could not be checked. */
  automated: number | null;
  signup: number | null;
  activation: number | null;
  paid: number | null;
}
export interface Funnel {
  days: number;
  steps: FunnelStep[];
  sources: SourceRow[];
  /** What a source column holds when it is not signups or payments. */
  sourceColumns?: Partial<Record<StepKey, string>>;
  /** More sources than could be read, so `sources` is left empty. */
  tooManySources: boolean;
  /** Visitors who look automated. null = could not be checked. */
  automated: {
    users: number;
    of: number;
    /** null = time was not measured then, so there is no telling. */
    previous: number | null;
    groups: { source: string; city: string; visits: number; users: number; engagedRate: number; secondsPerVisit: number }[];
    /** The groups in words. null when there are none. */
    text: string | null;
  } | null;
}
export interface Dropoff {
  from: StepKey;
  to: StepKey;
  fromLabel: string;
  toLabel: string;
  /** Visitors here leave out those who look automated; `allFrom` does not. */
  fromUsers: number;
  allFrom: number;
  toUsers: number;
  rate: number;
  previousRate: number | null;
  worse: boolean;
}
export interface EvidenceRow {
  label: string;
  current: number;
  /** Visits in a normal week; null when there is no history. */
  normal: number | null;
}
export interface Brief {
  id: string;
  name: string;
  status: "change" | "steady" | "small" | "nodata" | "unread";
  headline: string;
  /** Engaged visits, and visitors who look automated. */
  quality: string[];
  likely: string[];
  bots: boolean;
  change: {
    /** null when Google withheld the week; a minimum when status is unread. */
    current: number | null;
    /** normal, low and high are null before the first full earlier week. */
    normal: number | null;
    weeks: number;
    low: number | null;
    high: number | null;
    late: boolean;
    unusual: boolean;
    pct: number | null;
    direction: "up" | "down" | "flat";
    enoughHistory: boolean;
    enoughVisits: boolean;
    engagedRate: number | null;
    engaged: { current: number; normal: number | null } | null;
    /** Share of an unusual change made of visits that last next to no time. */
    shortShare: number | null;
  };
  driver: {
    dimension: DimensionKey;
    label: string;
    current: number;
    normal: number;
    share: number;
  } | null;
  funnel: Funnel;
  dropoff: Dropoff | null;
  action: {
    priority: number;
    text: string;
    evidence: DimensionKey | "funnel" | "visits";
  };
  checks: string[];
  evidence: Record<DimensionKey, EvidenceRow[]> & {
    days: { date: string; visits: number | null }[];
  };
  /** Breakdowns with more rows than could be read. Their evidence is empty. */
  tooMany: DimensionKey[];
  /** Breakdowns Google withheld rows from. Rows missing here are unknown. */
  heldBack: DimensionKey[];
}
export interface EstateBrief {
  headline: string;
  /** This week's visits across every project. */
  total: number | null;
  /** Projects whose visits Google partly withheld; the total is then a minimum. */
  unread: number;
  /** This week and a normal week, for the `compared` projects only. */
  current: number;
  normal: number;
  compared: number;
  projects: number;
  moved: number;
  top: { id: string; name: string; action: Brief["action"] } | null;
  order: string[];
}

/** A project's own event name per funnel step; missing steps use the defaults. */
export type EventMap = Partial<Record<"signup" | "activation" | "paid", string>> & {
  /** First day (YYYY-MM-DD) a step's numbers are correct. */
  correctFrom?: Partial<Record<"signup" | "activation" | "paid", string>>;
};
export function funnelEvents(map?: EventMap): Record<"signup" | "activation" | "paid", string[]>;
export function insightRequests(eventMap?: EventMap): { requests: object[] }[];
export function cleanLabel(raw: unknown): string;
export function buildBrief(input: {
  id: string;
  name: string;
  reports: (any[] | undefined)[];
  authSignups?: number | null;
  /** The 28 days before; null when unknown. */
  authSignupsBefore?: number | null;
  authUnread?: boolean;
  releases?: string[];
  eventMap?: EventMap;
  now?: number;
}): Brief;
export function buildEstateBrief(briefs: Brief[]): EstateBrief;
export function buildPrompt(briefs: Brief[]): string;
