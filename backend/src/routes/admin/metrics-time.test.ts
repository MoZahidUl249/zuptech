import { describe, expect, mock, test } from "bun:test";

mock.module("../../lib/db", () => ({ prisma: {} }));
mock.module("../../lib/auth", () => ({ auth: { api: { getSession: async () => null } } }));
const { dayStart, monthStart } = await import("./metrics");

describe("report days are Dhaka days (UTC+6), whatever the server's time zone", () => {
  test("02:00 in Dhaka belongs to that Dhaka date, not the previous UTC day", () => {
    // 2026-12-02 02:00 Dhaka = 2026-12-01 20:00 UTC
    const now = new Date("2026-12-01T20:00:00Z");
    // The Dhaka day started at 2026-12-02 00:00 Dhaka = 2026-12-01 18:00 UTC.
    expect(dayStart(0, now).toISOString()).toBe("2026-12-01T18:00:00.000Z");
    expect(dayStart(-1, now).toISOString()).toBe("2026-11-30T18:00:00.000Z");
  });

  test("late evening in Dhaka is still the same day", () => {
    const now = new Date("2026-12-02T17:30:00Z"); // 23:30 Dhaka
    expect(dayStart(0, now).toISOString()).toBe("2026-12-01T18:00:00.000Z");
  });

  test("months start at Dhaka midnight on the 1st", () => {
    const now = new Date("2026-11-30T19:00:00Z"); // 1 Dec 01:00 Dhaka
    expect(monthStart(0, now).toISOString()).toBe("2026-11-30T18:00:00.000Z");
    expect(monthStart(-1, now).toISOString()).toBe("2026-10-31T18:00:00.000Z");
  });
});
