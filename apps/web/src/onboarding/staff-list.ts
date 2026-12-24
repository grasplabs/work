import type { DirectoryPerson } from "@grasp-os/shared/directory";
import {
  leadsOfTeam,
  noTeamId,
  onboardingPeopleMax,
  onboardingTeamsMax,
  teamNameKey,
} from "@grasp-os/shared/onboarding";
import type {
  Roster,
  RosterInput,
  RosterPerson,
  RosterTeam,
} from "@grasp-os/shared/onboarding";
import { z } from "zod";

// A company's staff list, as its admin shares it in the onboarding: a CSV
// or Excel file with a row per person; or its directory, read from the
// Microsoft or Google sign-in it connected, which comes to a roster the
// same way. It is read in the browser and only names, email addresses,
// teams and jobs are kept: enough to know who to talk to and who leads
// which team. Its columns are found by their headings, in any of the
// languages Grasp speaks, wherever they are. Pure. From the prototype's
// `lib/staff-list.ts`.

type Column =
  | "name"
  | "first"
  | "last"
  | "email"
  | "team"
  | "title"
  | "lead"
  | "manager";

const columns: readonly Column[] = [
  "name",
  "first",
  "last",
  "email",
  "team",
  "title",
  "lead",
  "manager",
];

/** What a heading says, in the five languages, for each column Grasp reads. Matched as whole words. */
const headings: Record<Column, RegExp> = {
  name: /^(?:full ?name|name|naam|volledige naam|nom complet|nom et prénom|nombre completo|nombre y apellidos|vollständiger name|name, vorname|medewerker|employee|mitarbeiter|employé|empleado)$/iu,
  first:
    /^(?:first ?name|given name|voornaam|roepnaam|vorname|prénom|prenom|nombre)$/iu,
  last: /^(?:last ?name|surname|family name|achternaam|nachname|familienname|nom de famille|nom|apellidos?)$/iu,
  email:
    /^(?:e-?mail(?: ?address)?|work e-?mail|mail|e-?mailadres|werkmail|courriel|adresse e-?mail|correo(?: electrónico)?|e-?mail-adresse)$/iu,
  team: /^(?:team|teams|department|dept\.?|afdeling|teamnaam|abteilung|bereich|service|département|departement|équipe|equipe|departamento|equipo|area|área|unit|business unit|group|groep)$/iu,
  title:
    /^(?:job ?title|title|role|position|function|functie|functienaam|rol|stellenbezeichnung|funktion|rolle|fonction|poste|intitulé du poste|puesto|cargo)$/iu,
  lead: /^(?:lead|team ?lead|is lead|leads team|teamleider|leidinggevende\??|is leidinggevende|manager\??|is manager|führungskraft|teamleiter|responsable|chef d['’]équipe|jefe de equipo|líder)$/iu,
  manager:
    /^(?:manager|reports to|line manager|leidinggevende|manager naam|vorgesetzte[r]?|n\+1|supérieur|responsable directo|jefe|superior)$/iu,
};

/** A job that says its holder leads a team, in any of the five languages. */
const leadsByTitle =
  /\b(?:team ?lead(?:er)?|lead|head of|head|manager|teamleider|teamleidster|leidinggevende|hoofd|afdelingshoofd|teamleiter|abteilungsleiter|leiter|leiterin|chef|responsable|jefe|jefa|director|directeur|coördinator|coordinator|supervisor)\b/iu;
/** A cell that says yes. */
const yes = /^(?:yes|y|ja|j|x|✓|true|1|oui|sí|si)$/iu;
const byteOrderMark = /^﻿/u;
const lineBreak = /\r?\n/u;
const spaces = /\s+/gu;
const accents = /[̀-ͯ]/gu;
const notSlug = /[^a-z0-9]+/gu;
const slugEnds = /^-+|-+$/gu;
const trailingDashes = /-+$/u;

/** The longest name, team and job the onboarding keeps. */
const textMost = 80;
const emailSchema = z.email().max(120);

const quotedText = /"(?:[^"]|"")*"/gu;
/** How many of its first lines a CSV file's separator is told from: a title line above the headings is outweighed by the rows below it. */
const separatorLines = 10;

/** Whichever of comma, semicolon or tab the first lines with words in them use most, outside quotes. */
const separatorOf = (text: string): string => {
  const lines = text
    .split(lineBreak, 200)
    .filter((line) => line.trim() !== "")
    .slice(0, separatorLines)
    .map((line) => line.replaceAll(quotedText, ""));
  return (
    [",", ";", "\t"]
      .map((each) => ({
        each,
        count: lines.reduce(
          (sum, line) => sum + line.split(each).length - 1,
          0
        ),
      }))
      .toSorted((a, b) => b.count - a.count)[0]?.each ?? ","
  );
};

/** The rows in a CSV file: the separator is whichever of comma, semicolon or tab its first lines use most; quotes as CSV writes them. */
export const csvRows = (text: string): string[][] => {
  const lines = text.replace(byteOrderMark, "");
  const separator = separatorOf(lines);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < lines.length; at += 1) {
    const char = lines[at];
    if (quoted) {
      if (char === '"' && lines[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === separator) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && lines[at + 1] === "\n") {
        at += 1;
      }
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows.filter((each) => each.some((value) => value !== ""));
};

/** Which column holds what, by position, from a row of headings; none when it is not the heading row. */
const columnsOf = (row: string[]): Partial<Record<Column, number>> | null => {
  const found: Partial<Record<Column, number>> = {};
  for (const [index, heading] of row.entries()) {
    const said = heading.replaceAll(spaces, " ").trim();
    for (const column of columns) {
      // "Leidinggevende" heads both a yes-or-no column and a name column: a lead column only when the other is there.
      const ambiguous =
        column === "lead" &&
        headings.manager.test(said) &&
        found.manager === undefined;
      if (
        found[column] === undefined &&
        headings[column].test(said) &&
        !ambiguous
      ) {
        found[column] = index;
        break;
      }
    }
  }
  const named = found.name !== undefined || found.first !== undefined;
  return named && (found.team !== undefined || found.email !== undefined)
    ? found
    : null;
};

/** Words as an id: lower case, letters and digits, a dash between. */
const slugOf = (words: string): string =>
  words
    .normalize("NFKD")
    .replaceAll(accents, "")
    .toLowerCase()
    .replaceAll(notSlug, "-")
    .replaceAll(slugEnds, "")
    .slice(0, 36)
    .replace(trailingDashes, "") || "team";

/** A number from words, always the same for the same words: for ids that stay put. */
const hashOf = (words: string): string => {
  let hash = 2_166_136_261;
  for (let index = 0; index < words.length; index += 1) {
    // oxlint-disable-next-line no-bitwise -- FNV-1a
    hash ^= words.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  // oxlint-disable-next-line no-bitwise -- unsigned
  return (hash >>> 0).toString(36);
};

/** A person's id, from their email, or their name and team where there is no email address (or none that is one): the same person keeps it when the list comes in again. */
const personIdOf = (person: {
  email: string;
  name: string;
  team: string;
}): string => {
  const email = person.email.trim().toLowerCase();
  return `p-${hashOf(email === "" ? `${person.name.trim().toLowerCase()}|${person.team}` : email)}`;
};

/** A team's id, from its name: the same name gets the same id when the list comes in again. */
const teamIdOf = (name: string): string => `t-${slugOf(name)}`;

/**
 * The ids of the teams in one list, by name. Names that only differ in
 * case are one team. Names that come to the same id ("Sales / North" and
 * "Sales - North", or two that share their first 36 letters) are two
 * teams: the one that comes first in the list keeps the id, the next gets
 * `-2`, and so on, so a list read again gives every team the id it had.
 * The team named `noTeam`, for people the list gives no team, has its own
 * id (`noTeamId`) in every language.
 */
const teamIds = (noTeam: string) => {
  const byName = new Map<string, string>();
  const taken = new Set<string>();
  return (name: string): { id: string; fresh: boolean } => {
    const key = teamNameKey(name);
    const known = byName.get(key);
    if (known !== undefined) {
      return { id: known, fresh: false };
    }
    if (key === teamNameKey(noTeam)) {
      byName.set(key, noTeamId);
      return { id: noTeamId, fresh: true };
    }
    const base = teamIdOf(name);
    let id = base;
    for (let count = 2; taken.has(id); count += 1) {
      id = `${base}-${count}`;
    }
    byName.set(key, id);
    taken.add(id);
    return { id, fresh: true };
  };
};

/** What a staff list came to: the teams and their people, how many rows were left out, and whether its leads were said or guessed. */
export interface StaffList {
  roster: { teams: RosterTeam[]; people: RosterPerson[] } & RosterInput;
  /** Rows without a name, left out. */
  skipped: number;
  /** How the leads were found: said in a column, by who reports to whom, by job, or not at all. */
  leadsFrom: "column" | "manager" | "title" | "none";
}

/** Why a staff list could not be read: no headings Grasp knows, nobody in it, or more people or teams than an onboarding takes. */
export class StaffListError extends Error {
  readonly reason: "headings" | "empty" | "large";

  constructor(reason: "headings" | "empty" | "large") {
    super(reason);
    this.name = "StaffListError";
    this.reason = reason;
  }
}

interface Said {
  person: RosterPerson;
  lead: boolean;
  manager: string;
}

/** The lead of `team`: the one the list marks, else the one most report to, else the one whose job says so. */
const leadOf = (
  mine: Said[]
): { id: string; from: StaffList["leadsFrom"] } | null => {
  const marked = mine.find((each) => each.lead);
  if (marked !== undefined) {
    return { id: marked.person.id, from: "column" };
  }
  // The one most of the team reports to, when they are in the team themselves.
  const reportsTo = new Map<string, number>();
  for (const each of mine) {
    if (each.manager !== "") {
      reportsTo.set(each.manager, (reportsTo.get(each.manager) ?? 0) + 1);
    }
  }
  const [top] = [...reportsTo.entries()].toSorted((a, b) => b[1] - a[1]);
  const manager =
    top === undefined
      ? undefined
      : mine.find(
          (each) =>
            each.person.name.toLowerCase() === top[0] ||
            each.person.email === top[0]
        );
  if (manager !== undefined) {
    return { id: manager.person.id, from: "manager" };
  }
  const titled = mine.filter((each) => leadsByTitle.test(each.person.title));
  const [only] = titled;
  return titled.length === 1 && only !== undefined
    ? { id: only.person.id, from: "title" }
    : null;
};

const rank = { none: 0, title: 1, manager: 2, column: 3 } as const;

/** One person as a list or a directory gives them, before they are on a roster. */
interface Entry {
  name: string;
  email: string;
  /** Their team's name; empty for none. */
  team: string;
  title: string;
  /** Whether the list says they lead their team. */
  lead: boolean;
  /** Who they report to, by name or email address, in lower case; empty for nobody. */
  manager: string;
}

/**
 * The teams and their people, from the people a staff list or a directory
 * gives, in order: the one path into a roster, so people keep their ids
 * whichever way they come in. People without a team go in one named
 * `noTeam`. A team's lead is the one the list says leads it; else the one
 * most of the team reports to; else the one whose job says they lead.
 */
const rosterOf = (
  entries: Iterable<Entry>,
  noTeam: string
): Pick<StaffList, "roster" | "leadsFrom"> => {
  const teams = new Map<string, RosterTeam>();
  const teamIdIn = teamIds(noTeam);
  const people: RosterPerson[] = [];
  const said: Said[] = [];
  for (const entry of entries) {
    const name = entry.name.slice(0, textMost);
    const teamName = (entry.team || noTeam).slice(0, textMost);
    const { id: team, fresh } = teamIdIn(teamName);
    if (fresh) {
      if (teams.size >= onboardingTeamsMax) {
        throw new StaffListError("large");
      }
      teams.set(team, {
        id: team,
        name: teamName,
        lead: null,
        does: "",
        off: false,
      });
    }
    // Only an email address is one: "n/a" or "-" in many rows would make them all one person.
    const written = entry.email.toLowerCase();
    const email = emailSchema.safeParse(written).success ? written : "";
    const person: RosterPerson = {
      id: personIdOf({ email, name, team }),
      name,
      email,
      team,
      title: entry.title.slice(0, textMost),
      away: false,
    };
    if (people.some((each) => each.id === person.id)) {
      continue;
    }
    if (people.length >= onboardingPeopleMax) {
      throw new StaffListError("large");
    }
    people.push(person);
    said.push({ person, lead: entry.lead, manager: entry.manager });
  }
  if (people.length === 0) {
    throw new StaffListError("empty");
  }
  let leadsFrom: StaffList["leadsFrom"] = "none";
  for (const team of teams.values()) {
    const mine = said.filter((each) => each.person.team === team.id);
    const lead = leadOf(mine);
    if (lead !== null) {
      team.lead = lead.id;
      // A list may mark more than one lead of a team: the first leads, the others with them.
      const others = mine
        .filter((each) => each.lead && each.person.id !== lead.id)
        .map((each) => each.person.id);
      if (others.length > 0) {
        team.coLeads = others.slice(0, 20);
      }
      if (rank[lead.from] > rank[leadsFrom]) {
        leadsFrom = lead.from;
      }
    }
  }
  return { roster: { teams: [...teams.values()], people }, leadsFrom };
};

/**
 * The teams and their people in a staff list, by its rows: those without
 * a name are left out. The company's admin checks it on the next screen.
 */
export const staffListOf = (rows: string[][], noTeam: string): StaffList => {
  const at = rows.slice(0, 10).findIndex((row) => columnsOf(row) !== null);
  const found = at === -1 ? null : columnsOf(rows[at] ?? []);
  if (found === null) {
    throw new StaffListError("headings");
  }
  const cell = (row: string[], column: Column): string => {
    const index = found[column];
    return index === undefined
      ? ""
      : (row[index] ?? "").replaceAll(spaces, " ").trim();
  };
  let skipped = 0;
  const entries: Entry[] = [];
  for (const row of rows.slice(at + 1)) {
    const name =
      cell(row, "name") ||
      [cell(row, "first"), cell(row, "last")].filter(Boolean).join(" ");
    if (name === "") {
      skipped += 1;
      continue;
    }
    entries.push({
      name,
      email: cell(row, "email"),
      team: cell(row, "team"),
      title: cell(row, "title"),
      // A "leidinggevende" column holds a name in one company and a yes in the next: a yes means they lead.
      lead: yes.test(cell(row, "lead")) || yes.test(cell(row, "manager")),
      manager: cell(row, "manager").toLowerCase(),
    });
  }
  return { ...rosterOf(entries, noTeam), skipped };
};

/**
 * The teams and their people in the organization's directory: teams from
 * departments, leads from who reports to whom (else from jobs), and people
 * in no department in the team named `noTeam`. A manager is named by
 * their ID or email address in the directory, and found by either.
 */
export const directoryListOf = (
  people: readonly DirectoryPerson[],
  noTeam: string
): StaffList => {
  const byKey = new Map<string, DirectoryPerson>();
  for (const person of people) {
    byKey.set(person.id, person);
    if (person.email !== "") {
      byKey.set(person.email, person);
    }
  }
  const entries = people.map((person): Entry => {
    const manager =
      person.manager === null ? undefined : byKey.get(person.manager);
    return {
      name: person.name,
      email: person.email,
      team: person.department,
      title: person.title,
      lead: false,
      // As a staff list names them, so the lead is found the same way.
      manager:
        manager === undefined
          ? ""
          : manager.email || manager.name.toLowerCase(),
    };
  });
  return { ...rosterOf(entries, noTeam), skipped: 0 };
};

/**
 * `read` with each team the saved list has by name (any case) under the
 * saved one's id: core keeps a team under its members' team's id
 * (GRA-2055), never the id a list read here makes of its name. Every
 * saved id is its own team's alone: a team the saved list doesn't have
 * keeps the id read here unless a saved team has it, else takes the next
 * free one (`-2`, `-3`), so no two teams share an id and no new team
 * takes on what was kept for another.
 */
const underSavedIds = (
  read: StaffList["roster"],
  saved: Roster
): StaffList["roster"] => {
  const savedIds = new Map(
    saved.teams.map((team) => [teamNameKey(team.name), team.id])
  );
  const idOf = new Map<string, string>();
  const unmatched: string[] = [];
  for (const team of read.teams) {
    // The team for people without one keeps its own id, whatever its name.
    if (team.id === noTeamId) {
      continue;
    }
    const savedId = savedIds.get(teamNameKey(team.name));
    if (savedId === undefined) {
      unmatched.push(team.id);
    } else {
      idOf.set(team.id, savedId);
    }
  }
  const taken = new Set([...saved.teams.map((team) => team.id), ...unmatched]);
  for (const id of unmatched) {
    let free = id;
    if (saved.teams.some((team) => team.id === id)) {
      let next = 2;
      while (taken.has(free)) {
        free = `${id}-${next}`;
        next += 1;
      }
      taken.add(free);
    }
    idOf.set(id, free);
  }
  // Whoever is on the roster already keeps their id, matched on the address,
  // so one person read again from another source is never listed twice.
  const savedByEmail = new Map(
    saved.people
      .filter((person) => person.email !== "")
      .map((person) => [person.email.trim().toLowerCase(), person.id])
  );
  const readIds = new Set(read.people.map((person) => person.id));
  const personOf = new Map<string, string>();
  for (const person of read.people) {
    const savedId = savedByEmail.get(person.email.trim().toLowerCase());
    if (
      savedId !== undefined &&
      savedId !== person.id &&
      !readIds.has(savedId)
    ) {
      personOf.set(person.id, savedId);
    }
  }
  const personId = (id: string) => personOf.get(id) ?? id;
  return {
    teams: read.teams.map((team) => ({
      ...team,
      id: idOf.get(team.id) ?? team.id,
      lead: team.lead === null ? null : personId(team.lead),
      ...(team.coLeads === undefined
        ? {}
        : { coLeads: team.coLeads.map(personId) }),
    })),
    people: read.people.map((person) => ({
      ...person,
      id: personId(person.id),
      team: idOf.get(person.team) ?? person.team,
    })),
  };
};

/**
 * A staff list read again, with what the admin set on the one before kept
 * for the teams and people in both, by id: a team they switched off stays
 * off, someone marked away stays away, a lead they picked stays the lead
 * while still in that team, and what a team does stays said. `alongside`
 * are who else stays in their team besides the list (`addedTo`): a lead
 * among them stays the lead too.
 */
export const withSaved = (
  read: StaffList["roster"],
  saved: Roster | null,
  alongside: readonly { id: string; team: string }[] = []
): StaffList["roster"] => {
  if (saved === null) {
    return read;
  }
  const roster = underSavedIds(read, saved);
  const savedTeams = new Map(saved.teams.map((team) => [team.id, team]));
  const savedPeople = new Map(
    saved.people.map((person) => [person.id, person])
  );
  const teamOf = new Map(
    [...alongside, ...roster.people].map((person) => [person.id, person.team])
  );
  return {
    teams: roster.teams.map((team) => {
      const before = savedTeams.get(team.id);
      if (before === undefined) {
        return team;
      }
      const { coLeads: listed = [], ...rest } = team;
      const kept = before.lead !== null && teamOf.get(before.lead) === team.id;
      const lead = kept ? before.lead : team.lead;
      // Who else led it stays with the lead kept, each still in the team; else the list's.
      const coLeads = kept
        ? (before.coLeads ?? []).filter(
            (id) => id !== lead && teamOf.get(id) === team.id
          )
        : listed;
      return {
        ...rest,
        lead,
        ...(coLeads.length > 0 ? { coLeads } : {}),
        off: before.off,
        does: team.does === "" ? before.does : team.does,
      };
    }),
    people: roster.people.map((person) => {
      const before = savedPeople.get(person.id);
      return before === undefined ? person : { ...person, away: before.away };
    }),
  };
};

/**
 * A list or directory read now, added to the roster saved before rather
 * than put in its place: a company with Microsoft and Google both, or a
 * staff list on top of a sign-in, ends up as one roster. Someone in both
 * is one person (their id comes from their email), as the read has them;
 * whoever only the saved roster has stays, in their team. Too many in
 * all is too large, as one list would be.
 */
export const addedTo = (
  read: StaffList["roster"],
  saved: Roster | null
): StaffList["roster"] => {
  // Whoever only the saved roster has stays in their team, so a lead picked among them stays.
  const kept = withSaved(read, saved, saved?.people);
  if (saved === null) {
    return kept;
  }
  const inRead = new Set(kept.people.map((person) => person.id));
  const stay = saved.people.filter((person) => !inRead.has(person.id));
  const people = [...kept.people, ...stay];
  const teamOf = new Map(people.map((person) => [person.id, person.team]));
  const keptTeams = new Set(kept.teams.map((team) => team.id));
  const teams = [
    ...kept.teams,
    ...saved.teams
      .filter(
        (team) =>
          !keptTeams.has(team.id) &&
          stay.some((person) => person.team === team.id)
      )
      .map((team) => {
        // A lead the read moved to another team leads this one no more.
        const leads = leadsOfTeam(team).filter(
          (id) => teamOf.get(id) === team.id
        );
        const [lead = null, ...coLeads] = leads;
        const { coLeads: _before, ...rest } = team;
        return { ...rest, lead, ...(coLeads.length > 0 ? { coLeads } : {}) };
      }),
  ];
  if (
    people.length > onboardingPeopleMax ||
    teams.length > onboardingTeamsMax
  ) {
    throw new StaffListError("large");
  }
  return { teams, people };
};

/**
 * The organization from the HR platform, with what the admin set on the
 * roster before kept as `withSaved` keeps it, except who leads which
 * team: the lead the platform names, by who reports to whom, comes before
 * the one before, which a staff list or a directory may only have
 * guessed. A team the platform names no lead of keeps the one it had.
 */
export const withLeadsFrom = (
  roster: StaffList["roster"],
  saved: Roster | null
): StaffList["roster"] => {
  // The platform's leads by the ids the saved list has its teams under.
  const read = saved === null ? roster : underSavedIds(roster, saved);
  const kept = withSaved(read, saved);
  const named = new Map(read.teams.map((team) => [team.id, team.lead]));
  return {
    ...kept,
    teams: kept.teams.map((team) => {
      const lead = named.get(team.id) ?? team.lead;
      return {
        ...team,
        lead,
        coLeads: (team.coLeads ?? []).filter((id) => id !== lead),
      };
    }),
  };
};

/** An example staff list to fill in, as CSV: the headings Grasp reads, and two rows. */
export const exampleList = [
  "Name,Email,Team,Job title,Team lead",
  "Daan Bakker,daan@example.com,Customer service,Team lead customer service,yes",
  "Lisa Jansen,lisa@example.com,Customer service,Customer service agent,",
].join("\n");

/**
 * A staff list added to the people there are, on the leads step: its
 * teams under the ids the ones there have by name, and only the people
 * not in yet, by id or address. Who is in keeps everything the admin set;
 * a team keeps its lead, and one without takes the list's, when that one
 * is new. Too many people or teams together is `large`.
 */
export const withListAdded = (
  read: StaffList["roster"],
  saved: Roster | null
): StaffList["roster"] => {
  if (saved === null) {
    return read;
  }
  const roster = underSavedIds(read, saved);
  const savedIds = new Set(saved.people.map(({ id }) => id));
  const savedEmails = new Set(
    saved.people.map(({ email }) => email.toLowerCase()).filter(Boolean)
  );
  const fresh = roster.people.filter(
    (person) =>
      !savedIds.has(person.id) &&
      (person.email === "" || !savedEmails.has(person.email.toLowerCase()))
  );
  const freshIds = new Set(fresh.map(({ id }) => id));
  const readTeams = new Map(roster.teams.map((team) => [team.id, team]));
  const teams = [
    ...saved.teams.map((team) => {
      const lead = readTeams.get(team.id)?.lead ?? null;
      return team.lead === null && lead !== null && freshIds.has(lead)
        ? { ...team, lead }
        : team;
    }),
    ...roster.teams.filter(
      (team) =>
        !saved.teams.some((each) => each.id === team.id) &&
        fresh.some((person) => person.team === team.id)
    ),
  ].map((team) =>
    team.lead !== null &&
    !saved.people.some((person) => person.id === team.lead) &&
    !freshIds.has(team.lead)
      ? { ...team, lead: null }
      : team
  );
  if (
    saved.people.length + fresh.length > onboardingPeopleMax ||
    teams.length > onboardingTeamsMax
  ) {
    throw new StaffListError("large");
  }
  return { teams, people: [...saved.people, ...fresh] };
};
