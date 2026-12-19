import { busyOn } from "@grasp-os/shared/calendar-busy";
import type { ConnectResult } from "@grasp-os/shared/connect";

export const busyProjection = (
  action: string,
  result: ConnectResult
): ConnectResult => {
  const { busy, next } = busyOn(
    action === "calendar.calendars.primary.events.list"
      ? "google"
      : "microsoft",
    JSON.parse(result.output)
  );
  if (busy.some(({ start, end }) => start > end)) {
    throw new Error("Invalid interval");
  }
  return {
    output: JSON.stringify({
      busy: busy.filter(({ start, end }) => start !== end),
      next,
      complete: next === null,
    }),
    provenance: [],
  };
};
