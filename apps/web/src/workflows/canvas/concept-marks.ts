import { filledMark } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// Stand-in marks for apps Grasp has no licensed logo of (concept/workflow-
// canvas only, never merged): Outlook, Exact, Mollie and Sendcloud, each a
// simple mark in its brand's colour on Damsko's 24 grid, so the premium
// board's tiles hold colour and not a letter. They are not the brands'
// own marks: the real ones are a Damsko request (connections/brand-logos.ts
// takes a brand only as it draws itself).

/** A mark of filled parts on the 24 grid. */
const mark = (parts: { d: string; fill: string }[]): IconData =>
  filledMark(
    parts.map(
      (part, index) =>
        ["path", { key: `part-${index}`, d: part.d, fill: part.fill }] as const
    )
  );

/** Outlook's blue: a ring for the O beside the envelope's light panel. */
export const OutlookMark: IconData = mark([
  {
    d: "M12 5h8.5A1.5 1.5 0 0 1 22 6.5v11a1.5 1.5 0 0 1-1.5 1.5H12z",
    fill: "#28A8EA",
  },
  { d: "M12 12l10-5.5V8l-10 5.5z", fill: "#0364B8" },
  {
    d: "M3.5 4h9A1.5 1.5 0 0 1 14 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 18.5v-13A1.5 1.5 0 0 1 3.5 4z",
    fill: "#0F6CBD",
  },
  {
    d: "M8 8.25a3.75 3.75 0 1 1 0 7.5a3.75 3.75 0 0 1 0-7.5zm0 1.75a2 2 0 1 0 0 4a2 2 0 0 0 0-4z",
    fill: "#FFFFFF",
  },
]);

/** Exact's red: an e, a ring opened at its foot with a bar through it. */
export const ExactMark: IconData = mark([
  {
    d: "M5 2h14a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z",
    fill: "#E30613",
  },
  {
    d: "M12 6a6 6 0 1 1-4.24 10.24l1.42-1.42A4 4 0 1 0 12 8a4 4 0 0 0-3.87 3H15.9A3.9 3.9 0 0 0 12 8z",
    fill: "#FFFFFF",
  },
  { d: "M8 11h9.9v2H8z", fill: "#FFFFFF" },
]);

/** Mollie's black: an m of three strokes on a round tile. */
export const MollieMark: IconData = mark([
  { d: "M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20z", fill: "#000000" },
  {
    d: "M7 16.5V10.2a2.2 2.2 0 0 1 4.4 0v6.3h-1.6v-6.3a.6.6 0 0 0-1.2 0v6.3zm4.4 0V10.2a2.2 2.2 0 0 1 4.4 0v6.3h-1.6v-6.3a.6.6 0 0 0-1.2 0v6.3z",
    fill: "#FFFFFF",
  },
]);

/** Sendcloud's blue: a white cloud on a round tile. */
export const SendcloudMark: IconData = mark([
  { d: "M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20z", fill: "#1E73E8" },
  {
    d: "M8.5 16a3 3 0 0 1-.4-5.97A4 4 0 0 1 15.8 9.6A3.2 3.2 0 0 1 15.8 16z",
    fill: "#FFFFFF",
  },
]);
