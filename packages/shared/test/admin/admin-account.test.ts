import { describe, expect, it } from "vite-plus/test";

import { addMonths } from "../../src/admin/admin-account.ts";

describe("days", () => {
  it("a month on is the same day, or the last day the month has", () => {
    expect(addMonths("2026-10-01", 1)).toBe("2026-11-01");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2027-09-30", -3)).toBe("2027-06-30");
    expect(addMonths("2026-11-15", 2)).toBe("2027-01-15");
  });
});
