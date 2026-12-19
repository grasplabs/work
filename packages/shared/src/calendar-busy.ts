import { z } from "zod";

const googleEventsSchema = z.object({
  items: z.array(
    z.object({
      status: z.string().nullish(),
      transparency: z.string().nullish(),
      start: z
        .object({ dateTime: z.string().nullish(), date: z.string().nullish() })
        .nullish(),
      end: z
        .object({ dateTime: z.string().nullish(), date: z.string().nullish() })
        .nullish(),
    })
  ),
  next: z.string().min(1).max(4096).nullable(),
});

const graphEventsSchema = z.object({
  items: z.array(
    z.object({
      start: z.object({
        dateTime: z.string(),
        timeZone: z.literal("UTC").optional(),
      }),
      end: z.object({
        dateTime: z.string(),
        timeZone: z.literal("UTC").optional(),
      }),
      isAllDay: z.boolean().nullish(),
      isCancelled: z.boolean().nullish(),
      showAs: z.string().nullish(),
    })
  ),
  next: z.string().min(1).max(4096).nullable(),
});

/** How Outlook shows a time that leaves it free. */
const freeOnGraph: ReadonlySet<string> = new Set(["free", "workingelsewhere"]);

// Date-only bounds are company days. Resolve both midnights in Core,
// where the organization zone is known, including days that change offset.
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const day = z.iso.date();
const utc = (value: string) =>
  instant.parse(/Z|[+-]\d{2}:\d{2}$/u.test(value) ? value : `${value}Z`);
export const busyOn = (provider: "google" | "microsoft", output: unknown) => {
  if (provider === "google") {
    const { items, next } = googleEventsSchema.parse(output);
    return {
      next,
      busy: items.flatMap(({ status, transparency, start, end }) => {
        if (status === "cancelled" || transparency === "transparent") {
          return [];
        }
        if (typeof start?.date === "string" && typeof end?.date === "string") {
          return [{ start: day.parse(start.date), end: day.parse(end.date) }];
        }
        return [
          {
            start: instant.parse(start?.dateTime),
            end: instant.parse(end?.dateTime),
          },
        ];
      }),
    };
  }
  const { items, next } = graphEventsSchema.parse(output);
  return {
    next,
    busy: items.flatMap(({ start, end, isAllDay, isCancelled, showAs }) => {
      if (
        isCancelled === true ||
        freeOnGraph.has(showAs?.toLowerCase() ?? "")
      ) {
        return [];
      }
      const at =
        isAllDay === true
          ? (value: string) => day.parse(value.slice(0, 10))
          : utc;
      return [{ start: at(start.dateTime), end: at(end.dateTime) }];
    }),
  };
};
