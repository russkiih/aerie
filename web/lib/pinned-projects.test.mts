// Run: node --test --experimental-strip-types web/lib/pinned-projects.test.mts
import { test } from "node:test";
import assert from "node:assert/strict";

let backing: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in backing ? backing[k] : null),
  setItem: (k: string, v: string) => {
    backing[k] = String(v);
  },
  removeItem: (k: string) => {
    delete backing[k];
  },
};
const { pinnedFirst, pinnedKey, readPinned, savePinned } = await import("./pinned-projects.ts");

test("pins are kept per account and an empty list leaves nothing behind", () => {
  savePinned("Owner@Example.com", ["b"]);
  assert.deepEqual(readPinned("owner@example.com "), ["b"]);
  assert.deepEqual(readPinned("other@example.com"), []);
  assert.deepEqual(readPinned(null), []);
  savePinned("owner@example.com", []);
  assert.deepEqual(backing, {});
});

test("a save that fails says so", () => {
  const real = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error("full");
  };
  assert.equal(savePinned("a@example.com", ["b"]), false);
  localStorage.setItem = real;
  assert.equal(savePinned("a@example.com", ["b"]), true);
});

test("bad stored data reads as no pins", () => {
  for (const bad of ["{", "{}", "null", '"b"']) {
    backing[pinnedKey("a@example.com")] = bad;
    assert.deepEqual(readPinned("a@example.com"), []);
  }
  backing[pinnedKey("a@example.com")] = '["b", 1, "", "b", null]';
  assert.deepEqual(readPinned("a@example.com"), ["b"]);
});

test("pinned projects come first, everything else keeps its order", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  const ids = (list: { id: string }[]) => list.map((r) => r.id).join("");
  assert.equal(ids(pinnedFirst(rows, ["d", "b", "gone"])), "bdac");
  assert.equal(ids(pinnedFirst(rows, [])), "abcd");
});
