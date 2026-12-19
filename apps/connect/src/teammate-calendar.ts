import type { ConnectResult } from "@grasp-os/shared/connect";
import { z } from "zod";

const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const utc = z
  .object({ timeZone: z.literal("UTC"), dateTime: z.string() })
  .transform(({ dateTime }) =>
    dateTime.endsWith("Z") ? dateTime : `${dateTime}Z`
  )
  .pipe(timestamp);
const google = z.object({
  items: z.array(z.object({ start: timestamp, end: timestamp })),
  next: z.null(),
});
const microsoft = z.object({
  items: z.array(
    z.object({
      start: utc,
      end: utc,
      isCancelled: z.boolean().nullish(),
      showAs: z.string().nullish(),
    })
  ),
  next: z.string().min(1).max(4096).nullable(),
});
export const busyProjection = (
  action: string,
  result: ConnectResult
): ConnectResult => {
  const payload: unknown = JSON.parse(result.output);
  const { items, next } =
    action === "calendar.freebusy.query"
      ? google.parse(payload)
      : microsoft.parse(payload);
  const busy = items.flatMap((event) => {
    if (
      ("isCancelled" in event && event.isCancelled === true) ||
      ("showAs" in event &&
        ["free", "workingelsewhere"].includes(
          event.showAs?.toLowerCase() ?? ""
        ))
    ) {
      return [];
    }
    if (event.start >= event.end) {
      throw new Error("Invalid interval");
    }
    return [{ start: event.start, end: event.end }];
  });
  return {
    output: JSON.stringify({ busy, next, complete: next === null }),
    provenance: [],
  };
};
