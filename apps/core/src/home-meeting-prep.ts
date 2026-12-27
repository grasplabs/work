import { withinTime } from "@grasp-os/shared/deadline";
import type { HomeBriefEntry } from "@grasp-os/shared/home-preferences";
import { homeSkillLimits } from "@grasp-os/shared/home-skills";
import { errorName, log } from "@grasp-os/shared/log";
import type { WaitingFeed, WaitingItem } from "@grasp-os/shared/waiting";

import { recallAs } from "./brain/index.ts";
import { comingTo } from "./home-brief.ts";
import { shownLine } from "./home-text.ts";

// An invitation can name anyone. It never grants access to a person's or
// team's memories. Read company facts afresh, only for open cards, after
// connection checks. Never store them with the calendar, send them to a
// model, or give the invitation any tools. A recall failure costs no card.
type Meeting = Extract<HomeBriefEntry, { kind: "meeting" }>;

/** The meeting `item` is, unless the person declined it or set it aside. */
const meetingIn = (
  item: WaitingItem,
  states: WaitingFeed["itemStates"]
): Meeting | undefined =>
  item.kind === "brief" &&
  item.entry.kind === "meeting" &&
  item.entry.myResponse !== "declined" &&
  states[item.id] === undefined
    ? item.entry
    : undefined;

// Match whole names, never a shared first name or a substring of a word.
const words = (value: string): string =>
  ` ${value
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()} `;

const guestsOf = (entry: Meeting) =>
  entry.attendees.flatMap(({ name, response, externalDomain }) => {
    if (externalDomain === undefined || response === "declined") {
      return [];
    }
    const full = words(name).trim();
    // A domain is a search hint, never a company name to show. A company
    // must also be named in the invitation or in a fact about the guest.
    const company = externalDomain.split(".")[0] ?? "";
    return [
      {
        person: full.includes(" ") ? full : "",
        company: company.length >= 4 ? company : "",
      },
    ];
  });

/** Up to two short, verbatim facts, preferring the guest and then their company. */
const notesOf = (
  entry: Meeting,
  guests: ReturnType<typeof guestsOf>,
  facts: string[]
) => {
  const personal = facts.filter((fact) =>
    guests.some(
      ({ person }) => person !== "" && words(fact).includes(` ${person} `)
    )
  );
  const companies = guests.flatMap(({ company }) =>
    company !== "" &&
    [entry.text, ...personal].some((text) =>
      words(text).includes(` ${company} `)
    )
      ? [company]
      : []
  );
  const companyFacts = facts.filter(
    (fact) =>
      !personal.includes(fact) &&
      companies.some((name) => words(fact).includes(` ${name} `))
  );
  return [...personal.slice(0, 1), ...companyFacts, ...personal.slice(1)].slice(
    0,
    2
  );
};

/** One lexical recall for the whole feed. No embeddings, model tokens or external calls. */
export const withMeetingPrep = async (
  env: Env,
  userId: string,
  items: WaitingItem[],
  states: WaitingFeed["itemStates"],
  now: number
): Promise<WaitingItem[]> => {
  const meetings = items.flatMap((item) => {
    const entry = meetingIn(item, states);
    return entry === undefined ||
      entry.at === null ||
      Date.parse(entry.at) <= now
      ? []
      : [{ id: item.id, entry, guests: guestsOf(entry) }];
  });
  // Each name is at most 80 characters and a domain label at most 63.
  const terms = new Set(
    meetings.flatMap(({ guests }) =>
      guests.flatMap(({ person, company }) => [person, company].filter(Boolean))
    )
  );
  const question = [...terms].slice(0, 16).join(" ");
  if (question === "") {
    return items;
  }
  try {
    const { memories } = await withinTime(
      async () =>
        await recallAs(env, userId, {
          question,
          budget: { tokens: 800 },
          only: "memories",
          personal: false,
          company: true,
          asOf: new Date(now),
        }),
      500
    );
    const facts = [
      ...new Set(
        memories.flatMap((memory) => {
          const { statement } = memory;
          if (
            memory.type !== "fact" ||
            memory.contested ||
            memory.supersededBy !== undefined ||
            memory.store !== "shared" ||
            statement.length > homeSkillLimits.prepBullet ||
            /[<>@]/u.test(statement) ||
            shownLine(statement, homeSkillLimits.prepBullet) !== statement
          ) {
            return [];
          }
          return [statement];
        })
      ),
    ];
    const notes = new Map(
      meetings.map(({ id, entry, guests }) => [
        id,
        notesOf(entry, guests, facts),
      ])
    );
    return items.map((item) => {
      const meetingPrep = notes.get(item.id);
      return item.kind === "brief" &&
        meetingPrep !== undefined &&
        meetingPrep.length > 0
        ? { ...item, meetingPrep }
        : item;
    });
  } catch (error) {
    log.warn("home.meeting_prep_failed", { errorName: errorName(error) });
    return items;
  }
};

/**
 * With each meeting the open mail of who comes and who organizes it, two at
 * most. Their address alone says whose a mail is: anyone can take a name.
 */
export const withMeetingMail = (
  items: WaitingItem[],
  states: WaitingFeed["itemStates"]
): WaitingItem[] => {
  const mails = items.flatMap((item) => {
    if (
      item.kind !== "brief" ||
      item.entry.kind !== "reply" ||
      item.entry.mailUrl === null ||
      states[item.id] !== undefined
    ) {
      return [];
    }
    const { address, followUpOn, mailUrl, people, text } = item.entry;
    // Of one the person sent, whom it went to.
    const whose = followUpOn === undefined ? [address ?? ""] : people;
    return [{ title: text, url: mailUrl, whose }];
  });
  return items.map((item) => {
    const meeting = meetingIn(item, states);
    if (meeting === undefined) {
      return item;
    }
    const there = comingTo(meeting.organizerAddress, meeting.attendees);
    const meetingMail = mails
      .filter(({ whose }) => whose.some((address) => there.has(address)))
      .slice(0, 2)
      .map(({ title, url }) => ({ title, url }));
    return meetingMail.length > 0 ? { ...item, meetingMail } : item;
  });
};
