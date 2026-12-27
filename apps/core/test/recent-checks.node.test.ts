import { describe, expect, it } from "vite-plus/test";

import { RecentChecks } from "../src/platform/recent-checks.ts";

// What a module GET's gate keeps of a check that passed
// (apps/pages/address-route.ts `moduleChecks`). The ways it could fail: a
// check holds past its time, or before it passed; one key's check holds for
// another; a check that failed is kept; it grows without end.

describe("checks that passed recently", () => {
  it("holds a check only from when it passed until its time is up", () => {
    const checks = new RecentChecks(10, 10_000);
    const before = checks.holds("a", 1000);
    checks.passed("a", 1000);

    expect({
      before,
      at: checks.holds("a", 1000),
      justBefore: checks.holds("a", 10_999),
      past: checks.holds("a", 11_000),
      // Gone once past: no later read finds it again.
      after: checks.holds("a", 1000),
    }).toStrictEqual({
      before: false,
      at: true,
      justBefore: true,
      past: false,
      after: false,
    });
  });

  it("holds a check for its own key alone", () => {
    const checks = new RecentChecks(10, 10_000);
    checks.passed('["caller","host",1,false,"u1","s1"]', 0);

    expect({
      own: checks.holds('["caller","host",1,false,"u1","s1"]', 1),
      otherSession: checks.holds('["caller","host",1,false,"u1","s2"]', 1),
      otherAddress: checks.holds('["caller","host",1,true,"u1","s1"]', 1),
    }).toStrictEqual({ own: true, otherSession: false, otherAddress: false });
  });

  it("asks again under a clock set back past when a check passed", () => {
    const checks = new RecentChecks(10, 10_000);
    checks.passed("a", 5000);

    expect(checks.holds("a", 4999)).toBeFalsy();
  });

  it("keeps at most as many as it may, letting the oldest go first, one passed again counting as new", () => {
    const checks = new RecentChecks(2, 10_000);
    checks.passed("a", 0);
    checks.passed("b", 1);
    checks.passed("a", 2);
    checks.passed("c", 3);

    expect({
      size: checks.size,
      a: checks.holds("a", 4),
      b: checks.holds("b", 4),
      c: checks.holds("c", 4),
    }).toStrictEqual({ size: 2, a: true, b: false, c: true });
  });
});
