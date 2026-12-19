import badge from "../first-run-pictures/badge.webp";
import bell from "../first-run-pictures/bell.webp";
import calendar from "../first-run-pictures/calendar.webp";
import chart from "../first-run-pictures/chart.webp";
import chat from "../first-run-pictures/chat.webp";
import envelope from "../first-run-pictures/envelope.webp";
import files from "../first-run-pictures/files.webp";
import bank from "./bank.webp";
import bolt from "./bolt.webp";
import checklist from "./checklist.webp";
import clock from "./clock.webp";
import link from "./link.webp";
import pkg from "./package.webp";
import pen from "./pen.webp";
import phone from "./phone.webp";
import receipt from "./receipt.webp";
import search from "./search.webp";
import shield from "./shield.webp";
import table from "./table.webp";
import workflow from "./workflow.webp";

export const workIcons = {
  badge,
  bank,
  bell,
  bolt,
  calendar,
  chart,
  chat,
  checklist,
  clock,
  envelope,
  files,
  link,
  package: pkg,
  pen,
  phone,
  receipt,
  search,
  shield,
  table,
  workflow,
};
export type WorkIcon = keyof typeof workIcons;
