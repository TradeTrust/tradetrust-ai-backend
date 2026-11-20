import assert from "node:assert/strict";
import test from "node:test";
import { nextSgtMidnight, sgtDay } from "../src/sgt";

test("the usage day and reset follow Asia/Singapore", () => {
  const justBeforeMidnight = new Date("2026-11-10T15:59:00Z");
  const justAfterMidnight = new Date("2026-11-10T16:01:00Z");
  assert.equal(sgtDay(justBeforeMidnight), "2026-11-10");
  assert.equal(sgtDay(justAfterMidnight), "2026-11-11");
  assert.equal(nextSgtMidnight(justBeforeMidnight), "2026-11-11T00:00:00+08:00");
  assert.equal(nextSgtMidnight(justAfterMidnight), "2026-11-12T00:00:00+08:00");
});
