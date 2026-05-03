import test from "node:test";
import assert from "node:assert/strict";
import { getPreviousIsoWeekPeriod, zonedDateStartToUtcIso } from "../src/lib/utils/time.js";

test("previous ISO week uses the configured timezone and returns Monday through Sunday", () => {
  assert.deepEqual(
    getPreviousIsoWeekPeriod(new Date("2026-05-01T12:00:00.000Z"), "Europe/Moscow"),
    {
      digestDate: "2026-04-20",
      periodStart: "2026-04-20",
      periodEnd: "2026-04-26"
    }
  );
});

test("zoned date start converts local midnight to UTC", () => {
  assert.equal(
    zonedDateStartToUtcIso("2026-04-20", "Europe/Moscow"),
    "2026-04-19T21:00:00.000Z"
  );
});
