// Stripe billing backend for the hosted Aerie cloud build.
//
// This is the ONLY server-side component in Aerie, and it exists because
// Stripe cannot run recurring subscriptions without a webhook endpoint. It
// deliberately never touches a user's Firebase estate: the only thing stored
// is <verified email → subscription status>. Project data keeps flowing
// browser → Google, exactly as before.
//
// Self-hosted builds never call any of this (IS_CLOUD is false, so lib/tier.ts
// reports "pro" without a network round-trip).
//
// Identity comes from the Google OAuth access token the dashboard already
// holds. We hand it to Google's tokeninfo endpoint, which returns the verified
// email AND the token's audience — the audience check matters, because a token
// minted for some *other* OAuth client would otherwise be accepted here.

const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const Stripe = require("stripe");
const { reserveQuota } = require("./quota.js");

const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

admin.initializeApp();
const db = admin.firestore();

// Public, non-secret identifiers (they already ship in the web bundle).
const GOOGLE_CLIENT_ID =
  "122164526376-12ng726h8ff7t3qcgppc03hicara154s.apps.googleusercontent.com";
const APP_URL = "https://aerie-dashboard-app.web.app";
const PRICES = {
  annual: "price_1TvTQkDU82Y7dwOsX0xLohWW", // $108/yr — "$9/mo billed yearly"
  monthly: "price_1TvTQoDU82Y7dwOs0mUUBVcD", // $19/mo
};
const TRIAL_DAYS = 7; // annual only — see the checkout handler

// The included analyst runs on one key we own — no runtime model discovery
// (that is only correct for BYOK, where each key exposes a different model
// set). See docs/superpowers/specs/2026-07-21-ai-analyst-proxy-design.md.
//
// Ordered fallback chain. Google retires Gemini model IDs regularly, and a
// single pinned ID means the paid feature goes fully dark the day that
// happens. Each entry is tried in order until one responds; all are Flash
// tier, so the spend ceiling holds whichever one serves.
const ANALYST_MODELS = [
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
];
const ANALYST_CAP = 100;

// Each fallback attempt gets its own deadline. Without one, a hung model
// (connected but never responding) eats the whole function budget, the
// platform kills the invocation before the next model is tried, and the
// reserved credit is never refunded.
const ANALYST_ATTEMPT_TIMEOUT_MS = 20000;

// The real UI snapshot is a few KB. This is not a tuning knob — it is the
// ceiling that makes the monthly cap bound SPEND and not merely call count.
const ANALYST_MAX_PAYLOAD_BYTES = 64 * 1024;

// Kept in sync with the BYOK system prompt in web/lib/analyst.ts. The proxy
// holds it server-side so the browser only sends the metrics snapshot.
const ANALYST_SYSTEM = `You are Aerie's growth analyst. Aerie is a dashboard that shows a developer live metrics for their Firebase projects. You receive a JSON snapshot of one project's real numbers: users, Firestore documents and collections, GA4 traffic (daily active users for the selected window plus the previous window for comparison), traffic sources (top pages, referral sources, countries, devices, operating systems, events), sign-in methods, signups by month, and enabled Firebase services.

Write a short, concrete analysis for the developer who owns this app:

Insights
- 3 to 5 bullets, ranked by importance. Each grounded in specific numbers from the snapshot (cite them). Call out what is working, what looks like a problem, and anything that looks like bot/crawler noise rather than real users.

Actions
- 2 to 3 bullets. Specific next moves this developer should make, derived from the insights (e.g. which page type to double down on, which acquisition channel to invest in, which sign-in method to promote, what to instrument next).

Rules: plain text only — exactly the two section headers above, bullets starting with "- ". No preamble, no closing paragraph, no markdown syntax beyond the bullets. Keep every bullet to 1-2 sentences. If a section of the snapshot is null or empty, don't speculate about it.`;

const ALLOWED_ORIGINS = [
  APP_URL,
  "https://aerie-dashboard-app.firebaseapp.com",
  "http://localhost:3000",
  "http://localhost:4174",
];

function cors(req, res) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin))
    res.set("Access-Control-Allow-Origin", origin);
  res.set("Vary", "Origin");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return true;
  }
  return false;
}

// Verify a Google OAuth access token and return its verified email. Throws on
// anything suspicious: bad token, unverified email, or a token issued to a
// different OAuth client than ours.
async function verifiedEmail(accessToken) {
  if (!accessToken || typeof accessToken !== "string")
    throw new Error("missing token");
  const r = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(
      accessToken
    )}`
  );
  if (!r.ok) throw new Error("invalid token");
  const info = await r.json();
  if (info.aud !== GOOGLE_CLIENT_ID) throw new Error("wrong audience");
  if (!info.email || info.email_verified !== "true")
    throw new Error("unverified email");
  return String(info.email).toLowerCase();
}

// One document per paying identity, keyed by verified email. Written only by
// this backend; Firestore rules deny all client access (see firestore.rules).
const subDoc = (email) => db.collection("subscriptions").doc(email);

// How much a subscription status is worth to its owner: paid (2) > payment
// failing but recoverable (1) > ended or never started (0). The webhook never
// lets an event about one subscription replace a higher-ranked other one.
const statusRank = (st) =>
  st === "active" || st === "trialing"
    ? 2
    : st === "past_due" || st === "unpaid"
    ? 1
    : 0;
// Statuses that already give Pro: checkout refuses to sell another.
const PRO_STATUSES = new Set(["active", "trialing"]);
const ALREADY_PRO =
  "You already have Aerie Pro on this Google account. Reload the page in a minute to see it.";
// `code` lets the client show this text as-is (it must not be mistaken for a
// sign-in error).
const alreadyPro = (res) =>
  res.status(409).json({ error: ALREADY_PRO, code: "already_pro" });

// Pro = a live Stripe subscription, or a hand-set `comp: true` on the doc
// (complimentary/owner access). The webhook writes with merge and never
// touches `comp`, so a comp grant survives any later Stripe status change.
const isPro = (d) =>
  Boolean(
    d && (d.status === "active" || d.status === "trialing" || d.comp === true)
  );

// ── tier ────────────────────────────────────────────────────────────────────
// The dashboard's read path. Returns the caller's current entitlement.
exports.tier = onRequest(
  { secrets: [STRIPE_SECRET_KEY], cors: false },
  async (req, res) => {
    if (cors(req, res)) return;
    try {
      const email = await verifiedEmail((req.body || {}).googleToken);
      const snap = await subDoc(email).get();
      const d = snap.exists ? snap.data() : null;
      res.json({
        tier: isPro(d) ? "pro" : "free",
        status: d ? d.status : null,
        plan: d ? d.plan || null : null,
        currentPeriodEnd: d ? d.currentPeriodEnd || null : null,
      });
    } catch (e) {
      // Fail closed: an unverifiable caller is simply not a subscriber.
      res.status(401).json({ tier: "free", error: String(e.message || e) });
    }
  }
);

// ── checkout ────────────────────────────────────────────────────────────────
// Creates a Stripe Checkout Session for the verified caller and returns its URL.
exports.checkout = onRequest(
  { secrets: [STRIPE_SECRET_KEY], cors: false },
  async (req, res) => {
    if (cors(req, res)) return;
    try {
      const body = req.body || {};
      const plan = body.plan === "monthly" ? "monthly" : "annual";
      const email = await verifiedEmail(body.googleToken);
      const stripe = new Stripe(STRIPE_SECRET_KEY.value());

      // Complimentary Pro: nothing to sell. Live subscriptions are checked in
      // Stripe below (not from the Firestore mirror, which could be stale
      // after a missed webhook and would then lock the user out of paying).
      const snap = await subDoc(email).get();
      if (snap.exists && snap.data().comp === true) {
        alreadyPro(res);
        return;
      }

      // Every Stripe customer with this email (a past double checkout or a
      // hand-made customer can leave more than one).
      const customers = (await stripe.customers.list({ email, limit: 10 }))
        .data;
      // Check Stripe itself too: the webhook may not have landed yet (user
      // paid a minute ago in another tab). Collect every customer's
      // subscriptions FIRST, so a live one on any customer wins over a
      // failing one on another.
      const allSubs = [];
      for (const c of customers) {
        const subs = await stripe.subscriptions.list({
          customer: c.id,
          status: "all",
          limit: 20,
        });
        allSubs.push(...subs.data);
      }
      // A first payment that never went through (incomplete_expired) or is
      // still pending (incomplete) was never a real subscription and doesn't
      // use up the trial.
      const hadSubscription = allSubs.some(
        (s) => s.status !== "incomplete_expired" && s.status !== "incomplete"
      );
      // A subscription tagged for a DIFFERENT email (hand-edited customer)
      // still blocks a second purchase, but never grants this email Pro.
      const ownedBy = (s) => {
        const tag = s.metadata && s.metadata.email;
        return !tag || String(tag).toLowerCase() === email;
      };
      const liveAll = allSubs.filter((s) => PRO_STATUSES.has(s.status));
      if (liveAll.length) {
        // Self-heal: if a webhook was missed, the doc says free while Stripe
        // says paid. Mirror it now so "reload to see it" is true.
        const mine = liveAll.find(ownedBy);
        if (mine) {
          try {
            await writeSub(stripe, email, mine);
          } catch (e) {
            console.error("checkout self-heal failed", String(e.message || e));
          }
        }
        alreadyPro(res);
        return;
      }
      // Payment failing (or first payment unfinished) on an existing
      // subscription: send the user to pay
      // that subscription's open invoice (Stripe's hosted page) instead of
      // selling a second one. Paying it makes the subscription active again
      // via the webhook. No open invoice -> nothing to pay, so the old
      // subscription doesn't block a new checkout.
      for (const s of allSubs) {
        // incomplete = first payment still processing or needing action
        // (e.g. 3-D Secure); its open invoice is the way to finish it.
        if (
          s.status !== "past_due" &&
          s.status !== "unpaid" &&
          s.status !== "incomplete"
        )
          continue;
        const full = await stripe.subscriptions.retrieve(s.id, {
          expand: ["latest_invoice"],
        });
        const inv = full.latest_invoice;
        if (inv && inv.status === "open" && inv.hosted_invoice_url) {
          res.json({ url: inv.hosted_invoice_url });
          return;
        }
      }
      // Reuse the customer for this email so repeat checkouts don't fan out
      // into duplicate Stripe customers.
      const customer =
        customers[0] || (await stripe.customers.create({ email }));

      // Two tabs (or a double click) can each open a Checkout page and both
      // be paid. Expire the still-open sessions of every customer with this
      // email so only the newest one can complete. If one completed in the
      // meantime (expire fails), the user has just bought Pro: stop here.
      for (const c of customers) {
        const open = await stripe.checkout.sessions.list({
          customer: c.id,
          status: "open",
          limit: 10,
        });
        for (const o of open.data) {
          try {
            await stripe.checkout.sessions.expire(o.id);
          } catch (e) {
            const now = await stripe.checkout.sessions.retrieve(o.id);
            if (now.status === "complete") {
              alreadyPro(res);
              return;
            }
            // Still open (a passing Stripe error): don't create a second
            // payable page next to it. Ask the user to retry.
            if (now.status === "open") {
              res.status(503).json({
                error:
                  "Couldn't close your earlier checkout page. Try again in a minute.",
                code: "retry",
              });
              return;
            }
          }
        }
      }

      // The trial is an annual-plan incentive only. Monthly bills from day
      // one — a free week on a month-to-month plan gives away a quarter of
      // the first billing period for a subscription that can leave anyway.
      // And it is a FIRST-subscription incentive: anyone who ever had a
      // subscription under this email (cancelled included) pays from day one,
      // so cancel-and-resubscribe can't chain free weeks.
      const subscriptionData = { metadata: { email, plan } };
      if (plan === "annual" && !hadSubscription)
        subscriptionData.trial_period_days = TRIAL_DAYS;

      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: customer.id,
        client_reference_id: email,
        line_items: [{ price: PRICES[plan], quantity: 1 }],
        subscription_data: subscriptionData,
        success_url: `${APP_URL}/?upgraded=1`,
        cancel_url: `${APP_URL}/?upgrade_cancelled=1`,
        allow_promotion_codes: true,
      });
      res.json({ url: session.url });
    } catch (e) {
      res.status(400).json({ error: String(e.message || e) });
    }
  }
);

// ── analyst ───────────────────────────────────────────────────────────────
// The Cloud Pro analyst. Verifies the caller, enforces a monthly quota, then
// relays Gemini's SSE stream to the browser. ZERO RETENTION: the payload and
// the generated text pass through memory and are never logged or stored. The
// only Firestore write touches the two counter fields — see quota.js.
exports.analyst = onRequest(
  {
    secrets: [GEMINI_API_KEY],
    cors: false,
    // The default 60s can kill a slow thinking-model stream mid-flight, which
    // spends a credit and shows the user nothing; maxInstances bounds
    // concurrent invocation cost.
    timeoutSeconds: 120,
    maxInstances: 20,
  },
  async (req, res) => {
    if (cors(req, res)) return;
    // A YYYY-MM stamp; used both for the quota period and the reset check.
    const now = new Date();
    const period = `${now.getUTCFullYear()}-${String(
      now.getUTCMonth() + 1
    ).padStart(2, "0")}`;

    let email, payload;
    try {
      const body = req.body || {};
      email = await verifiedEmail(body.googleToken);
      payload = body.payload;
      if (!payload || typeof payload !== "object")
        throw new Error("missing payload");
      const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      if (payloadBytes > ANALYST_MAX_PAYLOAD_BYTES) {
        // Byte count only — never the payload itself.
        console.log("analyst payload too large", payloadBytes);
        res.status(413).json({ error: "payload too large" });
        return;
      }
    } catch (e) {
      // Do not log the body — only the reason.
      res.status(401).json({ error: String(e.message || e) });
      return;
    }

    // Entitlement + quota reservation in one transaction. Reserve BEFORE
    // calling Gemini so concurrent requests cannot slip past the cap.
    const ref = subDoc(email);
    let reserved;
    try {
      reserved = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const d = snap.exists ? snap.data() : null;
        if (!isPro(d)) {
          return { pro: false };
        }
        const q = reserveQuota(d, period, ANALYST_CAP);
        if (!q.allowed) return { pro: true, allowed: false };
        tx.set(
          ref,
          { analystCalls: q.calls, analystPeriod: q.period },
          { merge: true }
        );
        return { pro: true, allowed: true };
      });
    } catch (e) {
      console.error("analyst tx failed", String(e.message || e));
      res.status(502).json({ error: "analyst unavailable" });
      return;
    }

    if (!reserved.pro) {
      res.status(403).json({ error: "Cloud Pro required" });
      return;
    }
    if (!reserved.allowed) {
      res.status(429).json({ error: "monthly analyst limit reached" });
      return;
    }

    // Call Gemini, trying each model in ANALYST_MODELS in order until one
    // responds. A thrown fetch (network) or a non-OK response both count as
    // "this model did not work for us" and move on to the next. The credit
    // is refunded exactly once, and only if the entire chain fails — never
    // per-attempt, which would multiply-decrement the counter. This all
    // happens before any headers are sent, so switching models mid-loop is
    // still safe.
    let gRes = null;
    let servedModel = null;
    for (const model of ANALYST_MODELS) {
      let attempt;
      // Bounds only time-to-response-headers for THIS attempt. Cleared in
      // every branch below — including the winning one, before the relay
      // starts — so it can never fire against the SSE body read.
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), ANALYST_ATTEMPT_TIMEOUT_MS);
      try {
        attempt = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-goog-api-key": GEMINI_API_KEY.value(),
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: ANALYST_SYSTEM }] },
              contents: [
                {
                  role: "user",
                  parts: [
                    { text: `Project snapshot:\n${JSON.stringify(payload)}` },
                  ],
                },
              ],
              generationConfig: {
                // maxOutputTokens caps thinking + visible output COMBINED, so
                // leave headroom above what the answer alone needs (~400
                // tokens for 8 short bullets). thinkingLevel is the Gemini 3
                // control; the legacy thinkingBudget is rejected alongside it
                // with a 400, so only ever send the one that matches this
                // model's generation.
                maxOutputTokens: 4096,
                thinkingConfig: model.startsWith("gemini-3")
                  ? { thinkingLevel: "low" }
                  : { thinkingBudget: 512 },
              },
            }),
            signal: ctl.signal,
          }
        );
      } catch (e) {
        // Includes the timeout abort surfacing as an AbortError — treated
        // exactly like any other failed attempt: log and try the next model.
        // Model ID and error message are ours, not user content — safe to log.
        console.error("analyst model fallback", model, String(e.message || e));
        clearTimeout(timer);
        continue;
      }

      if (!attempt.ok || !attempt.body) {
        console.error("analyst model fallback", model, attempt.status);
        clearTimeout(timer);
        continue;
      }

      // Success: disarm the deadline now. The relay below reads the body
      // over a potentially long stream, and ctl.signal must not still be
      // able to fire against it.
      clearTimeout(timer);
      gRes = attempt;
      servedModel = model;
      break;
    }

    if (!gRes) {
      await refund(ref, period);
      console.error("analyst upstream exhausted all fallback models");
      res.status(502).json({ error: "analyst unavailable" });
      return;
    }

    // Relay the stream. Once headers are sent we cannot change the status, and
    // the credit is NOT refunded past this point (Gemini has begun billing).
    res.set("Content-Type", "text/event-stream");
    res.set("Cache-Control", "no-cache");
    res.set("Connection", "keep-alive");

    const reader = gRes.body.getReader();

    // A closed tab must stop the upstream pull — otherwise we keep paying
    // Gemini for tokens nobody will receive.
    // Node emits 'close' on the RESPONSE when the client goes away. (req's
    // 'close' fires when the body finishes parsing — long before we get here —
    // so listening there silently never fires.)
    let clientGone = false;
    res.on("close", () => {
      clientGone = true;
      reader.cancel().catch(() => {});
    });

    const dec = new TextDecoder();
    let buf = "";
    let usage = null;
    let finish = null;
    try {
      for (;;) {
        if (clientGone) break;
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const s = line.trim();
          if (!s.startsWith("data:")) continue;
          const data = s.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const j = JSON.parse(data);
            const text = (j.candidates?.[0]?.content?.parts || [])
              .map((p) => p.text || "")
              .join("");
            if (text) res.write(`data: ${JSON.stringify({ text })}\n\n`);
            if (j.usageMetadata) usage = j.usageMetadata;
            if (j.candidates?.[0]?.finishReason)
              finish = j.candidates[0].finishReason;
          } catch {
            // malformed chunk — skip, never log the chunk
          }
        }
      }
      if (finish && finish !== "STOP")
        res.write(
          `data: ${JSON.stringify({
            text: "\n\n[Analysis was cut short — try a narrower date range.]",
          })}\n\n`
        );
      res.write("data: [DONE]\n\n");
    } catch (e) {
      console.error("analyst relay", String(e.message || e));
    } finally {
      // Token counts + a bare finish-reason enum only — safe to log, no
      // payload, no text.
      if (usage)
        console.log(
          "analyst usage",
          servedModel,
          usage.promptTokenCount,
          usage.candidatesTokenCount,
          usage.thoughtsTokenCount,
          usage.totalTokenCount,
          finish
        );
      try {
        res.end();
      } catch {
        // client already gone — nothing to flush
      }
    }

    async function refund(docRef, per) {
      try {
        await db.runTransaction(async (tx) => {
          const snap = await tx.get(docRef);
          const d = snap.exists ? snap.data() : null;
          if (d && d.analystPeriod === per && Number(d.analystCalls) > 0) {
            tx.set(
              docRef,
              { analystCalls: Number(d.analystCalls) - 1 },
              { merge: true }
            );
          }
        });
      } catch (e) {
        console.error("analyst refund failed", String(e.message || e));
      }
    }
  }
);

// Mirror one Stripe subscription into the email's entitlement doc. Used by
// the webhook and by checkout's self-heal.
async function writeSub(stripe, email, sub) {
  if (!email) {
    console.error("no email for subscription", sub && sub.id);
    return;
  }
  const owner = String(email).toLowerCase();
  const ref = subDoc(owner);
  // 1. The same customer can hold another, better subscription (e.g. after a
  // double purchase the owner cancels the one we happen to store). Never
  // record "not paid" while a sibling is paid or recoverable: pick the best.
  // A sibling tagged for a DIFFERENT email is never used (hand-edited
  // customers must not hand Pro to someone else).
  if (statusRank(sub.status) < 2 && sub.customer) {
    const siblings = await stripe.subscriptions.list({
      customer: String(sub.customer),
      status: "all",
      limit: 20,
    });
    for (const o of siblings.data) {
      const tag = o.metadata && o.metadata.email;
      if (tag && String(tag).toLowerCase() !== owner) continue;
      if (statusRank(o.status) > statusRank(sub.status)) sub = o;
    }
  }
  // 2. One email can own subscriptions on different customers (e.g. an old
  // cancelled or unpaid one and a new active one). If the stored one is a
  // different subscription and Stripe says it currently ranks higher
  // (paid > payment failing > ended), keep it.
  const cur = await ref.get();
  const storedId = cur.exists ? cur.data().subscriptionId : null;
  if (storedId && storedId !== sub.id) {
    let stored = null;
    try {
      stored = await stripe.subscriptions.retrieve(storedId);
    } catch (e) {
      // Stored id no longer exists in Stripe: nothing to protect.
      if (!(e && e.code === "resource_missing")) throw e;
    }
    if (stored && statusRank(stored.status) > statusRank(sub.status)) {
      console.log("kept subscription", storedId, "over", sub.id);
      return;
    }
  }
  // 3. Plan and period come from the subscription actually being written.
  const item = sub.items && sub.items.data && sub.items.data[0];
  const plan =
    item && item.price && item.price.id === PRICES.monthly
      ? "monthly"
      : "annual";
  // Recent API versions moved the period boundary off the subscription and
  // onto each item; keep reading both so this survives either shape.
  const periodEnd =
    sub.current_period_end || (item && item.current_period_end) || null;
  await ref.set(
    {
      status: sub.status,
      plan,
      subscriptionId: sub.id,
      customerId: String(sub.customer),
      currentPeriodEnd: periodEnd,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}

// ── stripeWebhook ───────────────────────────────────────────────────────────
// Stripe's callback. Signature-verified against the raw body, then mirrored
// into Firestore as the single source of truth for entitlement.
exports.stripeWebhook = onRequest(
  { secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET], cors: false },
  async (req, res) => {
    const stripe = new Stripe(STRIPE_SECRET_KEY.value());
    let event;
    try {
      event = stripe.webhooks.constructEvent(
        req.rawBody,
        req.headers["stripe-signature"],
        STRIPE_WEBHOOK_SECRET.value()
      );
    } catch (e) {
      // A signature failure means the payload isn't from Stripe — never act.
      res.status(400).send(`signature: ${e.message}`);
      return;
    }

    try {
      const o = event.data.object;
      if (event.type === "checkout.session.completed") {
        // The session itself carries no status; read the subscription it made.
        const sub = await stripe.subscriptions.retrieve(o.subscription);
        await writeSub(stripe, o.client_reference_id || o.customer_email, sub);
      } else if (event.type.startsWith("customer.subscription.")) {
        // Stripe does not guarantee delivery order, and a 500 below makes it
        // RETRY an event hours later. Writing the event's own snapshot would
        // let a late "updated → active" (or a retried "created → trialing")
        // land after "deleted" and resurrect Pro for a cancelled customer.
        // Re-read the subscription's CURRENT state instead (cancelled
        // subscriptions stay retrievable), so every event converges on truth.
        const sub = await stripe.subscriptions.retrieve(o.id);
        // metadata.email is set at creation; fall back to the customer record
        // for subscriptions created outside our checkout (e.g. in the
        // dashboard by hand).
        let email = (sub.metadata && sub.metadata.email) || null;
        if (!email) {
          const c = await stripe.customers.retrieve(sub.customer);
          email = c && !c.deleted ? c.email : null;
        }
        await writeSub(stripe, email, sub);
      }
      res.json({ received: true });
    } catch (e) {
      // 500 so Stripe retries — a dropped event would strand a paying user.
      console.error("webhook handler failed", event.type, e);
      res.status(500).send("handler error");
    }

  }
);
