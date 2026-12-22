// Unit test for the saved event names.
// Run: node --test --experimental-strip-types web/lib/event-names.test.mts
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

const { readEventNames, saveEventNames, eventNamesKey, isEventName, onEventNames } =
  await import("./event-names.ts");

const A = "Owner@Example.com";

test("no email reads and saves nothing", () => {
  backing = {};
  assert.deepEqual(readEventNames(null, "p1"), {});
  assert.equal(saveEventNames(null, "p1", { signup: "joined" }), false);
  assert.deepEqual(backing, {});
});

test("saves per account and project, trimmed, blanks dropped", () => {
  backing = {};
  assert.equal(saveEventNames(A, "p1", { signup: " joined ", activation: "", paid: "paid_invoice" }), true);
  assert.deepEqual(readEventNames("owner@example.com", "p1"), { signup: "joined", paid: "paid_invoice" });
  assert.deepEqual(readEventNames(A, "p2"), {});
  assert.deepEqual(readEventNames("other@example.com", "p1"), {});
});

test("all blank goes back to defaults and cleans up", () => {
  backing = {};
  saveEventNames(A, "p1", { signup: "joined" });
  saveEventNames(A, "p1", {});
  assert.equal(eventNamesKey(A) in backing, false);
});

test("bad stored data and bad names are ignored", () => {
  backing = { [eventNamesKey(A)]: "{not json" };
  assert.deepEqual(readEventNames(A, "p1"), {});
  backing[eventNamesKey(A)] = JSON.stringify({ p1: { signup: 4, paid: "has space", other: "x" } });
  assert.deepEqual(readEventNames(A, "p1"), {});
  assert.deepEqual(readEventNames(A, "constructor"), {});
  assert.equal(isEventName("workspace_created"), true);
  assert.equal(isEventName("1st"), false);
  assert.equal(isEventName(""), false);
});

test("a save tells listeners; blocked storage reports failure", () => {
  backing = {};
  let calls = 0;
  const off = onEventNames(() => calls++);
  saveEventNames(A, "p1", { signup: "joined" });
  assert.equal(calls, 1);
  const saved = (globalThis as any).localStorage;
  const deny = () => {
    throw new Error("denied");
  };
  (globalThis as any).localStorage = { getItem: deny, setItem: deny, removeItem: deny };
  try {
    assert.deepEqual(readEventNames(A, "p1"), {});
    assert.equal(saveEventNames(A, "p1", { signup: "joined" }), false);
  } finally {
    (globalThis as any).localStorage = saved;
  }
  assert.equal(calls, 1);
  off();
  saveEventNames(A, "p1", {});
  assert.equal(calls, 1);
});

test("the day a step became correct is kept with the names, if it is a real day", () => {
  backing = {};
  assert.equal(saveEventNames(A, "p1", { correctFrom: { signup: "2026-05-04", paid: "" } }), true);
  assert.deepEqual(readEventNames(A, "p1"), { correctFrom: { signup: "2026-05-04" } });
  assert.deepEqual(readEventNames(A, "p2"), {});
  backing[eventNamesKey(A)] = JSON.stringify({ p1: { correctFrom: { signup: "2026-02-31", paid: 7, other: "2026-05-04" } } });
  assert.deepEqual(readEventNames(A, "p1"), {});
});
