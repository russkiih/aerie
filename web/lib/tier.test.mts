// How long a confirmed plan is trusted without asking.
// Run: node --test --experimental-strip-types web/lib/tier.test.mts
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// tier.ts imports its neighbours without a file extension, as the site does.
register(
  "data:text/javascript," +
    encodeURIComponent(
      `export const resolve = (s, c, next) => next(/^\\.\\/\\w+$/.test(s) ? s + ".ts" : s, c);`
    )
);
let saved: string | null = null;
(globalThis as any).localStorage = { getItem: () => saved, setItem() {}, removeItem() {} };
const { lastKnownTier, recentlyPro } = await import("./tier.ts");

const DAY = 86_400_000;
const plan = (tier: string, days: number, email = "a@example.com") => {
  saved = JSON.stringify({ email, tier, at: Date.now() - days * DAY });
};

test("a Pro plan confirmed in the last days needs no new question", () => {
  plan("pro", 0);
  assert.equal(recentlyPro("A@example.com"), true);
  plan("pro", 4.9);
  assert.equal(recentlyPro("a@example.com"), true);
});

test("it asks while the plan still shows, before it runs out", () => {
  plan("pro", 5.1);
  assert.equal(recentlyPro("a@example.com"), false);
  assert.equal(lastKnownTier("a@example.com"), "pro");
  plan("pro", 7.1);
  assert.equal(lastKnownTier("a@example.com"), null);
});

test("free, someone else's, future or broken plans are never taken as Pro", () => {
  plan("free", 0);
  assert.equal(recentlyPro("a@example.com"), false);
  plan("pro", 0, "b@example.com");
  assert.equal(recentlyPro("a@example.com"), false);
  plan("pro", -1);
  assert.equal(recentlyPro("a@example.com"), false);
  for (saved of [null, "{", "{}", '{"email":"a@example.com","tier":"pro"}'])
    assert.equal(recentlyPro("a@example.com"), false);
});
