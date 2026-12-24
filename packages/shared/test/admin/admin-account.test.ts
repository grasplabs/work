import { describe, expect, it } from "vite-plus/test";

import { addDays } from "../../src/admin/admin-account.ts";

describe("days", () => {
  it("count on by the calendar, across months and years", () => {
    expect(addDays("2026-09-30", 1)).toBe("2026-10-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});
