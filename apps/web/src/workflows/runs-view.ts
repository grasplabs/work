import type { ListedRun } from "@grasp-os/shared/workflows";

// What a row of Workflows › Runs says beside a run's name, in words: when
// it started (how long ago while that is short, its date after) and how
// long it took. Pure, so the list only draws them.

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/**
 * When a run started, as its row ends: how long ago within the last day
 * ("now", "5 min. ago", "3 hr. ago"), its date before that ("Dec 9"), with
 * the year where it isn't this one's.
 */
export const ranWhen = (at: string, now: Date, locale: string): string => {
  const date = new Date(at);
  const ago = now.getTime() - date.getTime();
  if (ago < dayMs) {
    const relative = new Intl.RelativeTimeFormat(locale, {
      numeric: "auto",
      style: "short",
    });
    if (ago < minuteMs) {
      return relative.format(0, "second");
    }
    return ago < hourMs
      ? relative.format(-Math.floor(ago / minuteMs), "minute")
      : relative.format(-Math.floor(ago / hourMs), "hour");
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(date);
};

/** How long a run took, in milliseconds; undefined while it hasn't ended. */
export const tookMs = ({
  createdAt,
  endedAt,
}: Pick<ListedRun, "createdAt" | "endedAt">): number | undefined =>
  endedAt === null
    ? undefined
    : Math.max(0, Date.parse(endedAt) - Date.parse(createdAt));

const units = [
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3600 },
  { unit: "minute", seconds: 60 },
  { unit: "second", seconds: 1 },
] as const;

/**
 * `ms` in its two largest whole units, the second left out where it is
 * none ("12s", "2m 14s", "3h", "2d 4h"), as `locale` writes units narrow
 * and lists them; under a second, in milliseconds ("66ms").
 */
export const durationWords = (ms: number, locale: string): string => {
  if (ms < 1000) {
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "millisecond",
      unitDisplay: "narrow",
    }).format(Math.max(0, Math.floor(ms)));
  }
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const at = units.findIndex((each) => seconds >= each.seconds);
  const [largest, next] = units.slice(at === -1 ? units.length - 1 : at);
  const parts =
    largest === undefined
      ? []
      : [
          { unit: largest.unit, amount: Math.floor(seconds / largest.seconds) },
          ...(next === undefined
            ? []
            : [
                {
                  unit: next.unit,
                  amount: Math.floor(
                    (seconds % largest.seconds) / next.seconds
                  ),
                },
              ]),
        ].filter(({ amount }, index) => index === 0 || amount > 0);
  return new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(
    parts.map(({ unit, amount }) =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "narrow",
      }).format(amount)
    )
  );
};
