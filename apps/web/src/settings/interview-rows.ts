import type { LinkToSend } from "@grasp-os/shared/onboarding";
import type {
  Campaign,
  CampaignTeam,
} from "@grasp-os/shared/onboarding-campaign";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// Settings › Interviews: what its two tables list, read from what core
// tells the admin (`onboarding.campaign`, `onboarding.links`). Pure.

/** Words as the page says them: a message translated, core's data as it is. */
export const say = (
  translator: I18n,
  words: MessageDescriptor | string
): string => (typeof words === "string" ? words : translator._(words));

/** Which day of the interviews today is, from 0; below 0 before they start. */
export const todayIndex = (campaign: Campaign): number =>
  Math.round(
    (Date.parse(`${campaign.today}T00:00:00Z`) -
      Date.parse(`${campaign.start}T00:00:00Z`)) /
      86_400_000
  );

/** False for a company of one group: the word "team" never shows. */
export const isGrouped = (campaign: Campaign): boolean =>
  campaign.teams.length > 1;

/** A row's name: the team's, or everyone in a company without teams. */
export const rowName = (
  each: CampaignTeam,
  grouped: boolean
): MessageDescriptor | string => (grouped ? each.name : msg`Everyone`);

/**
 * Where someone's link stands, as far as core tells the admin: its mail
 * failed for good (`failed`), it is out and the admin still has to send it
 * (`send`, only where the deployment sends no mail), it went (`sent`), or it
 * isn't out yet (`waiting`: for their team's moment, or for their lead).
 */
export type LinkStatus = "failed" | "send" | "sent" | "waiting";

/** One row of the links' table: a person core names, and their link. */
export interface LinkRow {
  person: string;
  name: string;
  /** Their team's name. */
  team: string;
  /** Empty when they have none. */
  email: string;
  /** The link's path; null where core gave none. */
  path: string | null;
  status: LinkStatus;
}

/** The statuses in the order the table starts in: what needs the admin first. */
const statusOrder: readonly LinkStatus[] = [
  "failed",
  "send",
  "sent",
  "waiting",
];

/** Where a status stands in that order. */
export const statusRank = (status: LinkStatus): number =>
  statusOrder.indexOf(status);

/** Whether a row needs the admin: an address to correct, or a link to send. */
export const needsAdmin = (row: LinkRow): boolean =>
  row.status === "failed" || row.status === "send";

/**
 * Everyone who takes part, each once: whose link is out, whose link mail
 * failed (the campaign's `mail` asks, with the address as the staff list has
 * it), and whose link isn't out yet, so the admin can find everyone, not only
 * the leads (a simulated run, 2026-11-28).
 */
export const linkRows = (
  campaign: Campaign,
  links: readonly LinkToSend[]
): LinkRow[] => {
  const failed = campaign.asks.filter((ask) => ask.kind === "mail");
  const failedPeople = new Set(failed.map(({ person }) => person));
  const rows: LinkRow[] = failed.map((ask) => ({
    person: ask.person,
    name: ask.name,
    team: ask.team,
    email: ask.email,
    path: links.find(({ person }) => person === ask.person)?.path ?? null,
    status: "failed",
  }));
  for (const link of links) {
    if (link.path === null && !failedPeople.has(link.person)) {
      rows.push({
        person: link.person,
        name: link.name,
        team: link.team,
        email: link.email,
        path: null,
        status: "waiting",
      });
    } else if (link.path !== null && !failedPeople.has(link.person)) {
      let status: LinkStatus = "sent";
      if (link.mailFailed) {
        status = "failed";
      } else if (link.fresh) {
        // No mail carried it (no address, or none was sent here) and the admin hasn't marked it sent.
        status = "send";
      }
      rows.push({
        person: link.person,
        name: link.name,
        team: link.team,
        email: link.email,
        path: link.path,
        status,
      });
    }
  }
  return rows.toSorted(
    (one, other) =>
      statusRank(one.status) - statusRank(other.status) ||
      one.name.localeCompare(other.name)
  );
};

/** Whether the interviews run today: a reminder goes only then. */
export const runsToday = (campaign: Campaign): boolean =>
  todayIndex(campaign) >= 0 && campaign.today <= campaign.closes;

/** Whether everyone asked in a team has talked. */
export const everyoneTalked = (team: CampaignTeam): boolean =>
  team.asked > 0 && team.talked >= team.asked;

/** How many of a team are still to talk. */
export const stillToTalk = (team: CampaignTeam): number =>
  Math.max(team.asked - team.talked, 0);
