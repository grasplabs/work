import badge from "../first-run-pictures/badge.webp";
import bell from "../first-run-pictures/bell.webp";
import calendar from "../first-run-pictures/calendar.webp";
import chart from "../first-run-pictures/chart.webp";
import chat from "../first-run-pictures/chat.webp";
import envelope from "../first-run-pictures/envelope.webp";
import files from "../first-run-pictures/files.webp";

export const workIcons = {
  badge,
  bell,
  calendar,
  chart,
  chat,
  envelope,
  files,
  // Related artwork until the individual renders arrive.
  clock: calendar,
  receipt: files,
  checklist: files,
  workflow: chart,
  table: chart,
  link: chat,
  phone: chat,
  package: files,
  pen: files,
  search: files,
  shield: badge,
  bank: chart,
  bolt: bell,
};
export type WorkIcon = keyof typeof workIcons;
