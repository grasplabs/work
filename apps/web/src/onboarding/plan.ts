import { leadsOfTeam } from "@grasp-os/shared/onboarding";
import type { Roster } from "@grasp-os/shared/onboarding";

// The story's days and people (plan-story.tsx), read from what the admin
// just chose: the plan's days and the teams' leads. Pure.

/** An ISO day as a date, at noon, so no time zone moves it. */
export const dayAt = (day: string): Date =>
  new Date(`${day.slice(0, 10)}T12:00:00Z`);

/** A day that falls on a weekend, moved to the Monday after; a weekday as it is. As an ISO day. */
export const weekdayOf = (day: string): string => {
  const date = dayAt(day);
  const weekday = date.getUTCDay();
  if (weekday === 6 || weekday === 0) {
    date.setUTCDate(date.getUTCDate() + (weekday === 6 ? 2 : 1));
  }
  return date.toISOString().slice(0, 10);
};

/** The teams that take part, and their leads by name, the first first: those who go first. */
export const leadsOf = (
  roster: Roster | null
): { team: string; leads: string[] }[] =>
  (roster?.teams ?? [])
    .filter((team) => !team.off)
    .map((team) => ({
      team: team.name,
      leads: leadsOfTeam(team).flatMap((id) => {
        const name =
          roster?.people
            .find((person) => person.id === id && !person.away)
            ?.name.trim() ?? "";
        return name === "" ? [] : [name];
      }),
    }));

/** Who the plan reaches, and when: told back by the story as the admin set it up. */
export interface Rounds {
  /** How many leads go first: those in teams that go on the first day. */
  leadCount: number;
  /** Their first names, where the list still has one. */
  leads: string[];
  /** Everyone else in those teams: they go once their lead has talked. */
  others: number;
  /** Teams held for later, by name, grouped by when they go (null: not planned yet). */
  held: { teams: string[]; at: string | null }[];
  /** Everyone who takes part, on any day. */
  total: number;
}

/** A name's first word, as Stephen says it. */
const firstName = (name: string): string => name.trim().split(/\s+/u)[0] ?? "";

/** Who the plan reaches and when, from the roster and the plan the admin set. Pure. */
export const roundsOf = (
  roster: Roster | null,
  plan: { later?: Record<string, string | null> | undefined } | null
): Rounds => {
  const later = plan?.later ?? {};
  const teams = (roster?.teams ?? []).filter((team) => !team.off);
  const people = (roster?.people ?? []).filter((person) => !person.away);
  const leads: string[] = [];
  let leadCount = 0;
  let others = 0;
  const held = new Map<string | null, string[]>();
  for (const team of teams) {
    const members = people.filter((person) => person.team === team.id);
    if (team.id in later) {
      if (members.length > 0) {
        const at = later[team.id] ?? null;
        held.set(at, [...(held.get(at) ?? []), team.name]);
      }
      continue;
    }
    const leading = new Set(leadsOfTeam(team));
    for (const person of members) {
      if (leading.has(person.id)) {
        leadCount += 1;
        const name = firstName(person.name);
        if (name !== "") {
          leads.push(name);
        }
      } else {
        others += 1;
      }
    }
  }
  return {
    leadCount,
    leads,
    others,
    held: [...held].map(([at, names]) => ({ teams: names, at })),
    total: people.filter((person) =>
      teams.some((team) => team.id === person.team)
    ).length,
  };
};
