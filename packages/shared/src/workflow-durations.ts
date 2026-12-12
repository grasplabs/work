// A workflow's time spans, as its SDK (`@grasp-os/runtime/workflow`)
// takes them and its format (`@grasp-os/workflow-schema`) writes them:
// `"30 minutes"`, `"3 days"`. One home, so both read a span alike.

const unitMs = new Map([
  ["second", 1000],
  ["minute", 60_000],
  ["hour", 3_600_000],
  ["day", 86_400_000],
  ["week", 604_800_000],
]);

/**
 * A time span, as a pattern JSON Schema and `RegExp` (with the `u` flag)
 * both read: a whole count of up to 9 digits, and its unit, singular or
 * plural.
 */
export const durationPattern =
  "^[1-9][0-9]{0,8} (?:second|minute|hour|day|week)s?$";

const durationRegExp = new RegExp(durationPattern, "u");

/** `duration`'s milliseconds, or undefined unless it is a time span. */
export const durationMs = (duration: string): number | undefined => {
  if (!durationRegExp.test(duration)) {
    return undefined;
  }
  const [count = "", unit = ""] = duration.split(" ");
  const ms = unitMs.get(unit.replace(/s$/u, ""));
  return ms === undefined ? undefined : Number(count) * ms;
};
