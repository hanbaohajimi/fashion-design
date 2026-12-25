import { defaultRepeatStrategy, getNextMillis } from "bullmq";
import { describe, expect, it } from "vitest";

const now = Date.parse("2026-01-01T00:00:02Z");

describe("BullMQ repeat scheduling with cron-parser 5", () => {
  it("keeps the recovery and expiry jobs on their interval boundaries", () => {
    expect(getNextMillis(now, { every: 5_000 })).toBe(now + 3_000);
    expect(getNextMillis(now, { every: 3_600_000 })).toBe(
      Date.parse("2026-01-01T01:00:00Z"),
    );
  });

  it.each([
    ["repeatable job", getNextMillis],
    ["job scheduler", defaultRepeatStrategy],
  ] as const)(
    "%s respects the timezone, UTC override and end of a cron schedule",
    (_name, next) => {
      const options = { pattern: "0 9 * * *", tz: "Asia/Shanghai" };
      expect(next(now, options)).toBe(Date.parse("2026-01-01T01:00:00Z"));
      expect(next(now, { ...options, utc: true })).toBe(
        Date.parse("2026-01-01T09:00:00Z"),
      );
      expect(next(now, { ...options, endDate: now + 1_000 })).toBeUndefined();
      expect(() => next(now, { pattern: "invalid" })).toThrow();
    },
  );
});
