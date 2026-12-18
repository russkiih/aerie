// Unit test for the hidden-projects storage helpers.
// Run: node --test --experimental-strip-types web/lib/hidden-projects.test.mts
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

const { readHidden, setProjectHidden, showAllHidden, splitHidden, hiddenKey } =
  await import("./hidden-projects.ts");

const A = "Owner@Example.com";
const B = "other@example.com";

test("no email reads and writes nothing", () => {
  backing = {};
  assert.deepEqual(readHidden(null), []);
  assert.deepEqual(setProjectHidden(undefined, "p1", true), []);
  assert.deepEqual(backing, {});
});

test("bad or wrong-shaped JSON reads as empty", () => {
  backing = {};
  backing[hiddenKey(A)] = "{not json";
  assert.deepEqual(readHidden(A), []);
  backing[hiddenKey(A)] = JSON.stringify({ p1: true });
  assert.deepEqual(readHidden(A), []);
  backing[hiddenKey(A)] = JSON.stringify(["p1", 3, null, "", "p1", "p2"]);
  assert.deepEqual(readHidden(A), ["p1", "p2"]);
});

test("toggle hides and shows, without duplicates", () => {
  backing = {};
  assert.deepEqual(setProjectHidden(A, "p1", true), ["p1"]);
  assert.deepEqual(setProjectHidden(A, "p1", true), ["p1"]);
  assert.deepEqual(setProjectHidden(A, "p2", true), ["p1", "p2"]);
  assert.deepEqual(setProjectHidden(A, "p1", false), ["p2"]);
  assert.deepEqual(readHidden(A), ["p2"]);
});

test("lists are per account, email case-insensitive", () => {
  backing = {};
  setProjectHidden(A, "p1", true);
  assert.deepEqual(readHidden("owner@example.com"), ["p1"]);
  assert.deepEqual(readHidden(B), []);
  setProjectHidden(B, "p9", true);
  assert.deepEqual(readHidden(A), ["p1"]);
  assert.deepEqual(readHidden(B), ["p9"]);
});

test("show all clears only that account", () => {
  backing = {};
  setProjectHidden(A, "p1", true);
  setProjectHidden(B, "p2", true);
  assert.deepEqual(showAllHidden(A), []);
  assert.deepEqual(readHidden(A), []);
  assert.equal(hiddenKey(A) in backing, false);
  assert.deepEqual(readHidden(B), ["p2"]);
});

test("storage that throws is survived", () => {
  const saved = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  try {
    assert.deepEqual(readHidden(A), []);
    assert.deepEqual(setProjectHidden(A, "p1", true), ["p1"]);
    assert.deepEqual(showAllHidden(A), []);
  } finally {
    (globalThis as any).localStorage = saved;
  }
});

test("splitHidden ignores stale ids and keeps order", () => {
  const ps = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(splitHidden(ps, []), [ps, []]);
  const [shown, hidden] = splitHidden(ps, ["b", "gone"]);
  assert.deepEqual(shown.map((p) => p.id), ["a", "c"]);
  assert.deepEqual(hidden.map((p) => p.id), ["b"]);
});
