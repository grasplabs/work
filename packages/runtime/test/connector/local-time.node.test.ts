import { describe, expect, it } from "vite-plus/test";

import {
  isLocalTime,
  isTimeZone,
  withSeconds,
} from "../../src/connector/local-time.ts";

// The times a connector writes to a calendar. A provider moves a day that
// doesn't exist on to the next one, and reads a zone it doesn't know as its
// own, so either would put a meeting at another time than the one asked for.

describe(isLocalTime, () => {
  it.each(["2026-10-26T14:30", "2026-10-26T14:30:59", "2028-02-29T00:00"])(
    "takes %s",
    (text) => {
      expect(isLocalTime(text)).toBeTruthy();
    }
  );

  it.each([
    "2026-02-30T14:30",
    "2026-10-26T24:00",
    "2026-10-26T14:30:60",
    "2026-10-26T14:30Z",
    "2026-10-26T14:30+02:00",
    "2026-10-26",
    "",
  ])("refuses %s", (text) => {
    expect(isLocalTime(text)).toBeFalsy();
  });
});

describe(isTimeZone, () => {
  it.each(["Europe/Amsterdam", "America/Argentina/Buenos_Aires", "UTC"])(
    "takes %s",
    (text) => {
      expect(isTimeZone(text)).toBeTruthy();
    }
  );

  it.each(["Europe/Atlantis", "+02:00", 'UTC", odata.maxpagesize="1', ""])(
    "refuses %s",
    (text) => {
      expect(isTimeZone(text)).toBeFalsy();
    }
  );
});

describe(withSeconds, () => {
  it("makes two local times compare as text", () => {
    expect(withSeconds("2026-10-26T14:30")).toBe("2026-10-26T14:30:00");
    expect(withSeconds("2026-10-26T14:30:15")).toBe("2026-10-26T14:30:15");
  });
});
