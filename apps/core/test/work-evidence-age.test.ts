import { nameKey } from "@grasp-os/shared/thinking";
import { isoWeekOf } from "@grasp-os/shared/work-knowledge";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { addSource } from "../src/brain/index.ts";
import { embedderModel } from "../src/models/embedder.ts";
import { settleOnboardingBrain } from "../src/onboarding/brain-bridge.ts";
import { intakeIds } from "../src/onboarding/brain-intake.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import {
  chatObjectOf,
  personalChatsOf,
  readResult,
  says,
  toolResults,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import {
  erasuresFailing,
  withRemovalsRefused,
} from "./brain-erasures-failing.ts";
import { handOverNow, restartOnboarding } from "./brain-interviews-harness.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { answering as objectAnswering, withEnv } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import {
  answering,
  answeringWith,
  eachAloneInTheStore,
  interviewOf,
} from "./interview-link.ts";
import { meantAs, questionVectorIn } from "./meaning-vectors.ts";
import { answeringProvider, recallDecision } from "./model-provider.ts";
import type { Answer, ProviderReply } from "./model-provider.ts";
import {
  agree,
  anonymous,
  claimsReply,
  eightTeam,
  fact,
  intake,
  mapReply,
  mapped,
  openLink,
  sevenTeam,
  sevenTold,
  team as newTeam,
  zendeskClaim,
  zendeskSaid,
} from "./onboarding-team.ts";
import type { Ids, PartJudge } from "./onboarding-team.ts";
import { recallFrom } from "./recall-from.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// How old what a piece of work rests on is (packages/shared/src/
// work-knowledge.ts, the week the onboarding notes with each claim and
// drawing it gives the Brain: brain-intake.ts `buildIntake`), through the
// onboarding as it draws the work and gives it to the Brain, its Knowledge
// tab, and what a chat's model is told of its hours in a real turn
// (`show_thinking`), and of the team's claims, drawings and routines it is
// handed from the Brain (brain/search.ts `forModel`), by the recall
// before a question and by its own search. The model provider is faked behind connect. Connect
// checks a model call's grant against its own clock, which a faked `Date`
// in the tests' isolate never reaches: so the interviews are made old
// instead, every time the store keeps of their agreements and approvals,
// and the weeks it noted of them, moved back alike (`agreedLongAgo`), and
// everything else runs now. The ways it can fail, tried here:
//
// - Drawing the work again from the same interviews making it look new:
//   its Knowledge tab, its sentences' weeks and the model's warning go by
//   when it was drawn.
// - New evidence not counting: someone who tells it again leaves it old.
// - Withdrawn evidence still counting: the newest agreement stays after
//   the person who made it withdrew.
// - What isn't evidence of it making it new: a line only counted
//   anonymously, a line the lead adds to their map, a line of someone it
//   rests on that the check finds backs none of it, a newer drawing
//   whose intake waits or failed, a line approved since a drawing kept
//   as it was when drawing it again was given up (never even checked),
//   or what the Brain's drawing leaves out: a case or the other way of a
//   step whose step it leaves out, someone's own count beside the team's
//   or one nobody could do in a week, or an end of a range it shows as
//   the other end (a team's or someone's own count, or how long one takes).
// - A withdrawal while the team's intake ran leaving its claims resting
//   on the new backers at the old week, dropping or rewording what it had
//   noted before, or its team never given again; or a withdrawal of
//   someone the intake isn't made from (in another team) keeping it from
//   being given, its model asked again; or its last try, made from
//   someone taken off the list, withdrawn or deleted meanwhile (one who
//   moved to another team since, whose drawing it still holds, too), or
//   due again in the very millisecond it was due at, settling the team
//   with what the others told unnoted.
// - A claim or drawing that no longer stands, as while a withdrawal waits
//   on the Brain, handed to the model, or said to be old; or
//   another side of a contested fact handed over without it, still
//   marked contested.
// - New evidence of a sixth person not counting, though only five are
//   counted for a part or a claim, or counting only in one order of what
//   the model cites.
// - A claim of a team whose work isn't drawn never dated.
// - A day, or a week, told to the model.
// - Someone's newer agreement marking new what doesn't rest on them.
// - Anything but a team's claim, drawing or routine marked old.
// - A late search marking a chat, or a search reading onboarding.

const idp = mockIdp();

/** A line of the tickets' people the check finds backs no part of it, nor any number. */
const unrelated = "Waters the plants in the lobby on Mondays.";
const backs = (_part: string, lines: readonly string[]) =>
  !lines.includes(unrelated);

/** Whether what was sent to a model names a day or a week. */
const dated = (requests: readonly { body?: unknown }[]): boolean =>
  /\d{4}-(?:\d{2}-\d{2}|W\d{2})/u.test(
    JSON.stringify(requests.map(({ body }) => body))
  );

const dayMs = 86_400_000;

/**
 * How far the interviews are moved back: 29 weeks, so every day of their
 * week is then more than 180 days ago, and a week noted moves to a week.
 */
const longAgoMs = 29 * 7 * dayMs;

/** `at` (ISO 8601), `longAgoMs` earlier. */
const back = (at: string): string =>
  new Date(Date.parse(at) - longAgoMs).toISOString();

/** The ISO week (`2026-W42`) `longAgoMs` before `week`. */
const weekBack = (week: string): string => {
  const [year = "", number = ""] = week.split("-W");
  // 4 January is always in week 1: its week's Monday starts the year's weeks.
  const fourth = Date.UTC(Number(year), 0, 4);
  const monday =
    fourth -
    ((new Date(fourth).getUTCDay() + 6) % 7) * dayMs +
    (Number(number) - 1) * 7 * dayMs;
  return isoWeekOf(new Date(monday - longAgoMs).toISOString());
};

/** Whose agreements a piece of work was drawn from, as the store keeps them. */
const agreedSchema = z.record(z.string(), z.string());

/**
 * Moves every agreement the store keeps back by `longAgoMs`, alike
 * everywhere it keeps one: when each person last agreed, the generation
 * drawn of them, whose agreements each piece of work was drawn from, when
 * each fact was approved, and the week noted with each claim and drawing
 * of them. For a team already handed over, leave its recorded weeks
 * untouched and schedule intake to refresh them from the approvals.
 */
const agreedLongAgo = async (
  refreshTeam?: string
): Promise<Map<string, string>> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const { sql } = state.storage;
    const people = sql
      .exec<{
        person: string;
        agreed_at: string;
        drawn_at: string | null;
      }>(
        "SELECT person, agreed_at, drawn_at FROM interview_states WHERE agreed_at IS NOT NULL"
      )
      .toArray();
    for (const { person, agreed_at: agreed, drawn_at: drawn } of people) {
      const [drawnAgreed = "", revocations = ""] = (drawn ?? "").split("|");
      sql.exec(
        "UPDATE interview_states SET agreed_at = ?, drawn_at = ? WHERE person = ?",
        back(agreed),
        drawn === null ? null : `${back(drawnAgreed)}|${revocations}`,
        person
      );
    }
    for (const { person, fact: id, revision, at } of sql
      .exec<{
        person: string;
        fact: string;
        revision: string;
        at: string;
      }>("SELECT person, fact, revision, at FROM approvals")
      .toArray()) {
      sql.exec(
        "UPDATE approvals SET at = ? WHERE person = ? AND fact = ? AND revision = ?",
        back(at),
        person,
        id,
        revision
      );
    }
    if (refreshTeam === undefined) {
      for (const table of ["brain_claims", "brain_drawings"]) {
        for (const { source, heard } of sql
          .exec<{
            source: string;
            heard: string | null;
          }>(`SELECT source, heard FROM ${table}`)
          .toArray()) {
          sql.exec(
            `UPDATE ${table} SET heard = ? WHERE source = ?`,
            heard === null ? null : weekBack(heard),
            source
          );
        }
      }
    } else {
      sql.exec(
        "INSERT INTO brain_teams (team, due_at) VALUES (?, ?) ON CONFLICT (team) DO UPDATE SET due_at = excluded.due_at",
        refreshTeam,
        new Date().toISOString()
      );
    }
    const works = sql
      .exec<{
        work: string;
        agreed: string;
      }>("SELECT work, agreed FROM drawn_works")
      .toArray();
    for (const { work, agreed } of works) {
      const moved = Object.fromEntries(
        Object.entries(agreedSchema.parse(JSON.parse(agreed))).map(
          ([person, at]) => [person, back(at)]
        )
      );
      sql.exec(
        "UPDATE drawn_works SET agreed = ? WHERE work = ?",
        JSON.stringify(moved),
        work
      );
    }
    return new Map(
      people.map(({ person, agreed_at: agreed }) => [person, back(agreed)])
    );
  });

const claimWeeks = async (claims: readonly { source: string }[]) => {
  await handOverNow();
  const brain = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
  const versions = await brain.readCurrent({
    reader: { person: "member", groups: ["company", "members"] },
    sources: claims.map(({ source }) => `claim:${source}`),
  });
  return versions.map(({ evidenceWeek }) => evidenceWeek ?? null);
};

/** A drawing the model answers with. */
const drawingReply = (value: unknown): ProviderReply => ({
  text: JSON.stringify(value),
  inputTokens: 100,
  outputTokens: 10,
});

/** Lea's map of her own rota alone: nothing the others tell is drawn. */
const rotaOnly = (ids: Ids): ProviderReply =>
  drawingReply({
    does: "Answers customers' questions",
    works: [
      {
        name: "planning the rota",
        local: "het rooster plannen",
        one: "rota",
        many: "rotas",
        doers: [ids.lea],
        share: 1,
      },
    ],
  });

/**
 * Tickets as drawn from `people`: a step each told (`step`), and the whole
 * team's count, 30 to 50 a week, at 12 minutes each, as each of them gave
 * it.
 */
const ticketsFrom = (
  people: readonly string[],
  step = "Open the ticket."
): ProviderReply =>
  drawingReply({
    steps: [{ text: step, by: people }],
    numbers: people.map((person) => ({
      person,
      quiet: 30,
      busy: 50,
      of: "team",
      per: "week",
      minutes: [-1, 12, -1],
    })),
  });

/** The model weighs the hours of `work`, then answers. */
const weighs = (work: string): Answer[] => [
  {
    text: "",
    toolCalls: [
      {
        id: `call_${crypto.randomUUID().replaceAll("-", "")}`,
        name: "show_thinking",
        arguments: {
          step: "Weighing the work.",
          shape: "hours",
          move: "hours",
          notes: [nameKey(work)],
        },
      },
    ],
    inputTokens: 200,
    outputTokens: 30,
  },
  says("Here is where the hours go."),
];

/**
 * A follow-up none of whose words the team's claim or drawing holds,
 * which finds them by meaning alone: a thin first pass, which the
 * analysis rewrites.
 */
const thinQuestion = "What happens with incoming support requests?";

/** The Brain's results as these tests read them (brain/search.ts `forModel`). */
const packSchema = z.object({
  oldNote: z.string().optional(),
  evidence: z.array(
    z.object({ source: z.string(), old: z.boolean().optional() })
  ),
  memories: z.array(
    z.object({
      source: z.string().nullable(),
      old: z.boolean().optional(),
      match: z.literal("meaning").optional(),
    })
  ),
});

/** What the Brain's results say was not found, and whether they were cut short. */
const missingSchema = z.object({
  notFound: z.array(z.string()),
  truncated: z.boolean(),
});

/** The memories and contested facts of the Brain's results, by id. */
const sidesSchema = z.object({
  memories: z.array(z.object({ memory: z.string(), contested: z.boolean() })),
  contested: z.array(z.object({ memories: z.array(z.string()) })),
});

/** A drawing's week, how often (low and high) and how long (quickest and longest) it says. */
const range = (
  heard: string,
  volume: number[] | null,
  took: number[] | null = null
) => ({ heard, volume, takes: took });

/** Whether each of `found` is marked old: `[]` where none was found. */
const marksOf = (found: readonly { old?: boolean }[]): boolean[] => [
  ...new Set(found.map(({ old }) => old === true)),
];

/**
 * What a pack handed to the model (a tool result's `text`) marks old, by
 * what each item rests on, and whether it names a week or one of `people`.
 */
const markedIn = (text: string | undefined, people: readonly string[]) => {
  const pack = packSchema.parse(readResult(text).returned);
  const from = (producer: string) =>
    pack.evidence.filter(({ source }) => source.startsWith(`${producer}:`));
  return {
    claim: marksOf(from("claim")),
    drawing: marksOf(from("drawing")),
    routine: marksOf(
      pack.memories.filter(
        ({ source }) => source?.startsWith("drawing:") === true
      )
    ),
    upload: marksOf(from("upload")),
    note: pack.oldNote ?? null,
    told:
      /\d{4}-W\d{2}/u.test(text ?? "") ||
      people.some((person) => (text ?? "").includes(person)),
  };
};

/**
 * What the recall and the search both hand over when the claim and the
 * drawing (with its routine) are old or not: the document never, and
 * neither a week nor anyone.
 */
const both = (claim: boolean, drawing: boolean) => {
  const marked: ReturnType<typeof markedIn> = {
    claim: [claim],
    drawing: [drawing],
    routine: [drawing],
    upload: [false],
    note:
      claim || drawing
        ? "Each item marked old was told more than 180 days ago: confirm with the person it still holds before relying on it."
        : null,
    told: false,
  };
  return { recall: marked, search: marked };
};

/**
 * Ops given once, from the seven and Ada, then due again for what Rik
 * tells since, its intake on its last try (`#intakeDue`) while
 * `meanwhile` happens, once, as its claims are put together, by the
 * clock at `frozen` (ms) when given: what that try gave, what the next
 * intake gave, and the weeks of the team's claims then.
 */
const lastTryWhile = async (
  meanwhile: (ids: Ids) => Promise<void>,
  frozen?: number
) => {
  const store = onboardingStore(env);
  const ids: Ids = await eightTeam();
  await mapped(ids, { map: rotaOnly(ids) });
  await sevenTold(ids);
  await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
  await intake(ids);
  await agreedLongAgo();
  if (frozen !== undefined) {
    vi.useFakeTimers({ toFake: ["Date"], now: frozen });
  }
  try {
    await agree(
      ids.rik,
      [
        fact("r1", "step", "Checks the queue at noon."),
        fact("r2", "system", "Tickets arrive in Zendesk."),
      ],
      1
    );
    const rikAgreed = await runInDurableObject(store, (_instance, state) => {
      const { sql } = state.storage;
      // Every try but the last used, and, on a frozen clock, due at
      // the very millisecond whatever comes meanwhile notes.
      sql.exec(
        "INSERT INTO draw_failures (item, tries, after) VALUES (?, 11, ?) ON CONFLICT (item) DO UPDATE SET tries = 11, after = excluded.after",
        `brain:${ids.team}`,
        new Date(0).toISOString()
      );
      if (frozen !== undefined) {
        sql.exec(
          "UPDATE brain_teams SET due_at = ? WHERE team = ?",
          new Date(frozen).toISOString(),
          ids.team
        );
      }
      return sql
        .exec<{ agreed_at: string }>(
          "SELECT agreed_at FROM interview_states WHERE person = ?",
          ids.rik
        )
        .one().agreed_at;
    });
    const lastCited = { ...zendeskClaim, cites: zendeskSaid.toReversed() };
    const reply = claimsReply([lastCited]);
    let happened = false;
    const { result: last } = await answeringWith(
      async (requests) => {
        if (!happened) {
          happened = true;
          await meanwhile(ids);
        }
        return reply(requests);
      },
      async () => await store.intakeNext()
    );
    vi.useRealTimers();
    const { gave: next } = await intake(ids, [lastCited]);
    const claims = await store.standingClaims();
    const heard = await claimWeeks(
      claims.filter(({ team }) => team === ids.team)
    );
    return {
      team: ids.team,
      rikWeek: isoWeekOf(rikAgreed),
      result: { last, next, weeks: heard },
    };
  } finally {
    vi.useRealTimers();
  }
};

/**
 * Ops' tickets drawn from Ada too and given, then Ada moved to Billing,
 * drawing them again without her given up so the drawing from her stays,
 * and Ops due again on its last intake try (`#intakeDue`) while
 * `meanwhile` happens, once, as its claims are put together: whether its
 * drawing still rests on her as that try begins, what the try gave, and
 * what the next intake gave once drawing the tickets again is given up
 * too (a drawing that gives nothing makes no team due).
 */
const formerTeamLastTryWhile = async (
  meanwhile: (ids: Ids) => Promise<void>
) => {
  const store = onboardingStore(env);
  const ids: Ids = await eightTeam();
  await mapped(ids);
  await sevenTold(ids);
  await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
  const tellers = [
    ids.max,
    ids.mia,
    ids.mo,
    ids.noor,
    ids.pim,
    ids.rik,
    ids.ada,
  ];
  await answeringWith(
    () => ticketsFrom(tellers),
    async () => {
      for (let round = 0; round < 5; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm draws them
        if ((await store.drawNext()) === null) {
          return;
        }
      }
    }
  );
  await intake(ids);
  const { roster } = await store.view();
  if (roster === null) {
    throw new Error("There is no list");
  }
  const billing = `${ids.team}-billing`;
  await store.saveRoster(
    {
      teams: [
        ...roster.teams,
        { id: billing, name: "Billing", lead: null, does: "", off: false },
      ],
      people: roster.people.map((person) =>
        person.id === ids.ada ? { ...person, team: billing } : person
      ),
    },
    { type: "system" }
  );
  /** Drawing the tickets again fails, every try, until it is given up. */
  const givenUp = async () => {
    await answeringWith(
      () => ({ status: 400, errorType: "invalid_request_error" }),
      async () => {
        for (let index = 0; index < 16; index += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one try at a time, a day apart
          if ((await store.drawNext(Date.now() + index * dayMs)) === null) {
            return;
          }
        }
      }
    );
  };
  // Drawn again without her, given up: the drawing from her stays, and
  // Ops is given to the Brain.
  await givenUp();
  await intake(ids);
  const works = await store.teamWorks(ids.team);
  const fromHer = works.some(
    ({ drawn }) => drawn?.from.includes(ids.ada) === true
  );
  await runInDurableObject(store, (_instance, state) => {
    state.storage.sql.exec(
      "INSERT INTO brain_teams (team, due_at) VALUES (?, ?) ON CONFLICT (team) DO UPDATE SET due_at = excluded.due_at",
      ids.team,
      new Date().toISOString()
    );
    state.storage.sql.exec(
      "INSERT INTO draw_failures (item, tries, after) VALUES (?, 11, ?) ON CONFLICT (item) DO UPDATE SET tries = 11, after = excluded.after",
      `brain:${ids.team}`,
      new Date(0).toISOString()
    );
  });
  const reply = claimsReply([zendeskClaim]);
  let happened = false;
  const { result: last } = await answeringWith(
    async (requests) => {
      if (!happened) {
        happened = true;
        await meanwhile(ids);
      }
      return reply(requests);
    },
    async () => {
      // Billing, should it be due, first: it gives nothing.
      for (let round = 0; round < 3; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one team at a time, as the alarm gives them
        const item = await store.intakeNext();
        if (item === null || item === `brain:${ids.team}`) {
          return item;
        }
      }
      return null;
    }
  );
  // Her drawing went with her: drawn again, given up too, so drawing
  // makes Ops due for nothing new.
  await givenUp();
  const { gave: next } = await intake(ids);
  return { team: ids.team, fromHer, last, next };
};

describe(
  "how old what a piece of work rests on is",
  { timeout: 240_000 },
  () => {
    eachAloneInTheStore();

    it("goes by the newest approval it rests on: never by drawing it again, a line only counted anonymously, the lead's map or an intake that waits or fails; newer once someone tells it again, and old again once they withdraw", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      const rota = drawingReply({
        steps: [{ text: "Plan the rota.", by: [ids.lea] }],
      });
      /** Draws whatever is due: the map, the rota from Lea alone and the tickets from `people`. */
      const drawAll = async (people: readonly string[]) => {
        await answeringWith(
          (requests) => {
            const asked = JSON.stringify(requests.at(-1)?.body ?? null);
            if (!asked.includes("interviewed the people who do one piece")) {
              return mapReply(ids);
            }
            return asked.includes("planning the rota")
              ? rota
              : ticketsFrom(people);
          },
          async () => {
            for (let round = 0; round < 5; round += 1) {
              // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm draws them
              if ((await store.drawNext()) === null) {
                return;
              }
            }
          }
        );
      };
      const drawn = async (people: readonly string[]) => {
        await drawAll(people);
        return await intake(ids, [zendeskClaim], backs);
      };
      await drawn(tellers);
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(
        ({ drawn: drawing }) => drawing?.from.includes(ids.max) === true
      );
      if (tickets === undefined) {
        throw new Error("The tickets weren't drawn");
      }
      const work = await intakeIds.workflow(ids.team, tickets.id);

      /** What an admin's Knowledge tab, the Brain and a chat's model say of the tickets now. */
      const seen = async () => {
        const [admin, member] = await Promise.all([
          signedInApi(idp, "admin"),
          signedInApi(idp, "user"),
        ]);
        const [known, brain] = await Promise.all([
          admin.api.brain.work(work),
          member.api.brain.read(),
        ]);
        const drawing = brain.workflows
          .find(({ id }) => id === work)
          ?.drawings?.at(-1);
        const chats = await personalChatsOf(
          member.userId,
          ...weighs(known.name)
        );
        const { chat, ask } = await chats.newChat();
        await ask("Where do the hours go?");
        const kept = await transcript(chats.stub, chat.id);
        const model = kept
          .flatMap((message) =>
            message.role === "toolResult" &&
            message.toolName === "show_thinking"
              ? message.content.flatMap((part) =>
                  part.type === "text" ? [part.text] : []
                )
              : []
          )
          .join("\n");
        return {
          freshness: known.freshness,
          heard: drawing?.heard,
          drawnOn: drawing?.date,
          // The week each of its sentences says it came in.
          weeks: [...new Set(known.sentences.map(({ week }) => week))],
          hours: model.split("\n")[2],
          // Neither a day nor a week reaches the model.
          dated: /\d{4}-(?:\d{2}-\d{2}|W\d{2})/u.test(model),
        };
      };
      // 30 to 50 a week, 12 minutes each.
      const line = `- ${tickets.name}: 8 h a week`;
      const warned = `${line} (told more than 180 days ago: confirm with the person it still holds before relying on it)`;

      const fresh = await seen();
      // Its people told it long ago; nothing new said since.
      const agreed = await agreedLongAgo();
      const longAgo = [
        ...new Set(
          tellers.map((person) => isoWeekOf(agreed.get(person) ?? ""))
        ),
      ];
      const old = await seen();
      // Drawn again from the same interviews, today.
      await store.drawWorkAgain(tickets.id, { type: "system" });
      await drawn(tellers);
      const redrawn = await seen();
      /** As old as it was, drawn on `drawnOn`. */
      const stillOld = (drawnOn: string | undefined) => ({
        freshness: "old",
        heard: longAgo[0],
        drawnOn,
        weeks: longAgo,
        hours: warned,
        dated: false,
      });
      expect({ longAgo, fresh, old, redrawn }).toStrictEqual({
        // The six agreed within one test, so in one week.
        longAgo: [old.heard],
        fresh: {
          freshness: "recent",
          heard: isoWeekOf(fresh.drawnOn ?? ""),
          drawnOn: fresh.drawnOn,
          weeks: [isoWeekOf(fresh.drawnOn ?? "")],
          hours: line,
          dated: false,
        },
        old: stillOld(fresh.drawnOn),
        // When it was drawn says so; how old it is, and the week its
        // sentences came in, stay.
        redrawn: stillOld(redrawn.drawnOn),
      });

      // Rik agrees to one line more, only counted anonymously: nothing
      // new of how the team works.
      const r1 = fact("r1", "step", "Checks the queue at noon.");
      const r2 = anonymous(
        fact("r2", "step", "Checks the queue again before leaving.")
      );
      await agree(ids.rik, [r1, r2], 1);
      await drawn(tellers);
      const anonymously = await seen();
      // Lea adds a line to her map, of nothing it draws, and it is drawn
      // again as it was: the same tickets, which rest on her only as
      // context.
      await agree(
        ids.lea,
        [
          fact("l1", "work", "Max, Mia and Mo handle new tickets."),
          fact(
            "l2",
            "system",
            "The team lives in Zendesk and the lead's own rota sheet."
          ),
          fact("l3", "rule", "The team meets on Mondays."),
        ],
        1
      );
      await drawn(tellers);
      const remapped = await seen();
      const mappedNow = await store.teamWorks(ids.team);
      const sameTickets = mappedNow.some(({ id }) => id === tickets.id);
      expect({ anonymously, remapped, sameTickets }).toStrictEqual({
        anonymously: stillOld(anonymously.drawnOn),
        remapped: stillOld(remapped.drawnOn),
        sameTickets: true,
      });

      // Rik, the sixth it was drawn from, shares a line today that the
      // check finds backs nothing of it: no model is told when.
      const u = fact("r4", "step", unrelated);
      await agree(ids.rik, [r1, r2, u], 2);
      const { requests } = await drawn(tellers);
      const unbacked = await seen();
      expect({ unbacked, dated: dated(requests) }).toStrictEqual({
        unbacked: stillOld(unbacked.drawnOn),
        dated: false,
      });

      // Rik tells it again, today: drawn anew from it at once, its intake
      // waiting, then failing, then given again. Only five are counted
      // for its step, Rik not among them; what he told counts all the same.
      await agree(
        ids.rik,
        [r1, r2, u, fact("r3", "step", "Answers the oldest ticket first.")],
        3
      );
      await drawAll(tellers);
      const waiting = await seen();
      await intake(ids, [{ ...zendeskClaim, fails: true }]);
      const failed = await seen();
      await answeringWith(
        claimsReply([zendeskClaim], backs),
        // Past when its intake may be tried again.
        async () => await store.intakeNext(Date.now() + 30 * 60_000)
      );
      const toldAgain = await seen();
      // Rik withdraws: what rests on him goes, and it is drawn without him.
      await interviewOf(await openLink(ids.rik)).withdraw();
      await drawn(tellers.filter((person) => person !== ids.rik));
      const withdrawn = await seen();
      expect({ waiting, failed, toldAgain, withdrawn }).toStrictEqual({
        // The drawing given before stands, as old as it was.
        waiting: stillOld(remapped.drawnOn),
        failed: stillOld(failed.drawnOn),
        toldAgain: {
          freshness: "recent",
          heard: isoWeekOf(toldAgain.drawnOn ?? ""),
          drawnOn: toldAgain.drawnOn,
          weeks: [isoWeekOf(toldAgain.drawnOn ?? "")],
          hours: line,
          dated: false,
        },
        withdrawn: stillOld(withdrawn.drawnOn),
      });
    });

    it("marks the team's claims, drawings and routines a chat's model is handed old by the same rule, in the recall before a question and its own search, and nothing else", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      const drawn = async (people: readonly string[]) => {
        await answering(
          [ticketsFrom(people)],
          async () => await store.drawNext()
        );
        await intake(ids, [zendeskClaim], backs);
        await handOverNow();
      };
      await drawn(tellers);
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(
        ({ drawn: drawing }) => drawing?.from.includes(ids.max) === true
      );
      if (tickets === undefined) {
        throw new Error("The tickets weren't drawn");
      }
      // Not the team's: a document, however old, is never marked.
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: "Zendesk export: every new ticket from Zendesk, each night.",
        readers: { kind: "everyone" },
      });
      const member = await signedInApi(idp, "user");
      const question = "How are new tickets handled in Zendesk?";
      const people = [...tellers, ids.lea, ids.sam];

      /** What the recall before `question` and the model's own search of it are handed, marked. */
      const handed = async () => {
        const chats = await personalChatsOf(
          member.userId,
          toolStep("searchBrain", { question }),
          says("They come in through Zendesk.")
        );
        const { chat, ask } = await chats.newChat();
        await withEnv(
          chats,
          { ONBOARDING: undefined },
          async () => await ask(question)
        );
        const [recall] = await toolResults(chats.stub, chat.id, {
          recalls: true,
        });
        const calls = await toolResults(chats.stub, chat.id);
        const search = calls.find(({ tool }) => tool === "searchBrain");
        return {
          recall: markedIn(recall?.text, people),
          search: markedIn(search?.text, people),
        };
      };
      const fresh = await handed();
      // Its people told it long ago; nothing new said since.
      const sources = async () => {
        const { items, memories } =
          await member.api.brainSources.search(question);
        expect(JSON.stringify({ items, memories })).not.toMatch(
          /evidenceWeek|\d{4}-W\d{2}/u
        );
        return items
          .filter(
            ({ source }) =>
              source.producer === "claim" || source.producer === "drawing"
          )
          .map(({ source, version }) => ({ source, version }));
      };
      const initial = await sources();
      expect(initial).toHaveLength(2);
      await agreedLongAgo(ids.team);
      await intake(ids, [zendeskClaim], backs);
      await handOverNow();
      await expect(sources()).resolves.toStrictEqual(initial);
      const old = await handed();
      // Drawn again from the same interviews, today, as a new source.
      await store.drawWorkAgain(tickets.id, { type: "system" });
      await drawn(tellers);
      const redrawn = await handed();
      // Rik shares a line today that the check finds backs nothing of the
      // tickets: drawn anew, it rests on what it did.
      const r1 = fact("r1", "step", "Checks the queue at noon.");
      const u = fact("r3", "step", unrelated);
      await agree(ids.rik, [r1, u], 1);
      await drawn(tellers);
      const unbacked = await handed();
      // Rik tells the tickets again, today: the drawing rests on him, the
      // Zendesk claim doesn't.
      await agree(
        ids.rik,
        [r1, u, fact("r2", "step", "Checks the queue again before leaving.")],
        2
      );
      await drawn(tellers);
      const toldAgain = await handed();
      // Rik withdraws: the drawing is drawn without him.
      await interviewOf(await openLink(ids.rik)).withdraw();
      await drawn(tellers.filter((person) => person !== ids.rik));
      const withdrawn = await handed();
      expect({
        fresh,
        old,
        redrawn,
        unbacked,
        toldAgain,
        withdrawn,
      }).toStrictEqual({
        fresh: both(false, false),
        old: both(true, true),
        redrawn: both(true, true),
        unbacked: both(true, true),
        toldAgain: both(true, false),
        withdrawn: both(true, true),
      });
    });

    it("dates a team's claim by when the facts it rests on were approved, though none of its people's work is drawn", async () => {
      const store = onboardingStore(env);
      // Ada too: with Rik gone, seven who tell their own work still hold
      // the team's claims.
      const ids: Ids = await eightTeam();
      // Lea maps only her own rota: what the others tell is never drawn.
      await mapped(ids, { map: rotaOnly(ids) });
      await sevenTold(ids);
      await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
      await intake(ids);
      /** The weeks of the team's claims standing, and how many of its drawings do. */
      const claimed = async () => {
        const [claims, drawings] = await Promise.all([
          store.standingClaims(),
          store.standingDrawings(),
        ]);
        const own = claims.filter(({ team }) => team === ids.team);
        const heard = await claimWeeks(own);
        return {
          claims: own.length,
          weeks: [...new Set(heard)].flatMap((week) =>
            week === null ? [] : [week]
          ),
          drawings: drawings.filter(({ team }) => team === ids.team).length,
        };
      };
      const fresh = await claimed();
      const agreed = await agreedLongAgo(ids.team);
      await intake(ids);
      const old = await claimed();
      const longAgo = isoWeekOf(agreed.get(ids.max) ?? "");
      // Rik says it too, today: a sixth, though a claim rests on five. The
      // model cites his line last, after the five's.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", "Tickets arrive in Zendesk."),
        ],
        1
      );
      const lastCited = { ...zendeskClaim, cites: zendeskSaid.toReversed() };
      await intake(ids, [lastCited]);
      const sixth = await claimed();
      const rikAgreed = await runInDurableObject(
        store,
        (_instance, state) =>
          state.storage.sql
            .exec<{ agreed_at: string }>(
              "SELECT agreed_at FROM interview_states WHERE person = ?",
              ids.rik
            )
            .one().agreed_at
      );
      // It rests on him then: once he withdraws, it falls at once. Made
      // again once Ada says something new of something else, it is as old
      // as the five's.
      await interviewOf(await openLink(ids.rik)).withdraw();
      const withdrawn = await claimed();
      await agree(
        ids.ada,
        [
          fact("a1", "step", "Answers the chat."),
          fact("a2", "step", "Prints the invoices."),
        ],
        1
      );
      await intake(ids, [lastCited]);
      const madeAgain = await claimed();
      expect({
        fresh: { ...fresh, weeks: fresh.weeks.map(weekBack) },
        old,
        sixth,
        withdrawn,
        madeAgain,
      }).toStrictEqual({
        // The week it was told, moved back as the store's agreements were.
        fresh: { claims: 1, weeks: [longAgo], drawings: 0 },
        old: { claims: 1, weeks: [longAgo], drawings: 0 },
        sixth: { claims: 1, weeks: [isoWeekOf(rikAgreed)], drawings: 0 },
        withdrawn: { claims: 0, weeks: [], drawings: 0 },
        madeAgain: { claims: 1, weeks: [longAgo], drawings: 0 },
      });
    });

    it("takes down a claim resting on someone who comes to lead its team beside its lead, and keeps it as it was while someone it holds comes to lead it or moves away during its intake, giving the team again after its wait", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await eightTeam();
      await mapped(ids, { map: rotaOnly(ids) });
      await sevenTold(ids);
      await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
      await intake(ids);
      const agreed = await agreedLongAgo();
      const longAgo = isoWeekOf(agreed.get(ids.max) ?? "");
      /** How many of the team's claims stand, and their weeks. */
      const claimed = async () => {
        const claims = await store.standingClaims();
        const own = claims.filter(({ team }) => team === ids.team);
        const heard = await claimWeeks(own);
        return { claims: own.length, weeks: heard };
      };
      /** The list, with `coLeads` leading the team beside Lea. */
      const leadingBeside = async (coLeads: readonly string[]) => {
        const { roster } = await store.view();
        if (roster === null) {
          throw new Error("There is no list");
        }
        await store.saveRoster(
          {
            ...roster,
            teams: roster.teams.map((team) =>
              team.id === ids.team ? { ...team, coLeads: [...coLeads] } : team
            ),
          },
          { type: "system" }
        );
      };
      // Rik says it too, today: the newest, it rests on him.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", "Tickets arrive in Zendesk."),
        ],
        1
      );
      const rikAgreed = await runInDurableObject(
        store,
        (_instance, state) =>
          state.storage.sql
            .exec<{ agreed_at: string }>(
              "SELECT agreed_at FROM interview_states WHERE person = ?",
              ids.rik
            )
            .one().agreed_at
      );
      const lastCited = { ...zendeskClaim, cites: zendeskSaid.toReversed() };
      await intake(ids, [lastCited]);
      const sixth = await claimed();
      /** Ada says one thing more, of something else: the team is due again. */
      const adaAgain = async (times: number) => {
        await agree(
          ids.ada,
          Array.from({ length: times + 1 }, (_, at) =>
            fact(`a${at + 1}`, "step", `Answers chat number ${at + 1}.`)
          ),
          times
        );
      };
      // He comes to lead it beside Lea: what rests on him falls at once.
      // Made again, it rests on the others alone.
      await leadingBeside([ids.rik]);
      const coLead = await claimed();
      await adaAgain(1);
      await intake(ids, [lastCited]);
      const withoutHim = await claimed();
      // He no longer leads it, and the team is given again; while its
      // claims are put together he comes to lead it once more.
      await leadingBeside([]);
      await adaAgain(2);
      const reply = claimsReply([lastCited]);
      let led = false;
      const { result: during } = await answeringWith(
        async (requests) => {
          if (!led) {
            led = true;
            await leadingBeside([ids.rik]);
          }
          return reply(requests);
        },
        async () => await store.intakeNext()
      );
      const meanwhile = await claimed();
      // Tried again once its wait is over, with nothing new told: of the
      // five alone.
      const { gave: retried } = await intake(
        ids,
        [lastCited],
        undefined,
        undefined,
        Date.now() + 30 * 60_000
      );
      const again = await claimed();
      // Ada, whose facts it holds but whom it doesn't rest on, moves to
      // another team while the next intake's claims are put together.
      const words = async () => {
        const claims = await store.standingClaims();
        return claims
          .filter(({ team }) => team === ids.team)
          .map(({ text }) => text);
      };
      const billing = `${ids.team}-billing`;
      const movedAway = async () => {
        const { roster } = await store.view();
        if (roster === null) {
          throw new Error("There is no list");
        }
        await store.saveRoster(
          {
            teams: [
              ...roster.teams,
              {
                id: billing,
                name: "Billing",
                lead: null,
                does: "",
                off: false,
              },
            ],
            people: roster.people.map((person) =>
              person.id === ids.ada ? { ...person, team: billing } : person
            ),
          },
          { type: "system" }
        );
      };
      await adaAgain(3);
      const reworded = { ...lastCited, text: "Zendesk receives the tickets." };
      const rewordedReply = claimsReply([reworded]);
      let moved = false;
      const { result: moving } = await answeringWith(
        async (requests) => {
          if (!moved) {
            moved = true;
            await movedAway();
          }
          return rewordedReply(requests);
        },
        async () => await store.intakeNext()
      );
      const whileMoving = { ...(await claimed()), words: await words() };
      const { gave: givenAgain } = await intake(
        ids,
        [reworded],
        undefined,
        undefined,
        Date.now() + 30 * 60_000
      );
      const afterMove = { ...(await claimed()), words: await words() };
      // He no longer leads it, and the team is due again, for something
      // new it holds. Its intake is on its last try, and he comes to lead
      // it again while that runs: the team stays due, never settled with
      // what it was due for unnoted, and is given at once.
      await leadingBeside([]);
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO brain_teams (team, due_at) VALUES (?, ?) ON CONFLICT (team) DO UPDATE SET due_at = excluded.due_at",
          ids.team,
          new Date().toISOString()
        );
        state.storage.sql.exec(
          "INSERT INTO draw_failures (item, tries, after) VALUES (?, 11, ?) ON CONFLICT (item) DO UPDATE SET tries = 11, after = excluded.after",
          `brain:${ids.team}`,
          new Date(0).toISOString()
        );
      });
      let ledLast = false;
      const { result: last } = await answeringWith(
        async (requests) => {
          if (!ledLast) {
            ledLast = true;
            await leadingBeside([ids.rik]);
          }
          return rewordedReply(requests);
        },
        async () => {
          // Billing, due since she moved, first: it gives nothing.
          for (let round = 0; round < 3; round += 1) {
            // oxlint-disable-next-line no-await-in-loop -- one team at a time, as the alarm gives them
            const item = await store.intakeNext();
            if (item === null || item === `brain:${ids.team}`) {
              return item;
            }
          }
          return null;
        }
      );
      const afterLast = await claimed();
      const { gave: givenAfterLast } = await intake(ids, [reworded]);
      expect({
        sixth,
        coLead,
        withoutHim,
        during,
        meanwhile,
        retried,
        again,
        moving,
        whileMoving,
        givenAgain,
        afterMove,
        last,
        afterLast,
        givenAfterLast,
      }).toStrictEqual({
        sixth: { claims: 1, weeks: [isoWeekOf(rikAgreed)] },
        coLead: { claims: 0, weeks: [] },
        withoutHim: { claims: 1, weeks: [longAgo] },
        during: `brain:${ids.team}`,
        // Never noted resting on him, nor at his week: the claim of the
        // five stands as it was, at their week.
        meanwhile: { claims: 1, weeks: [longAgo] },
        retried: `brain:${ids.team}`,
        again: { claims: 1, weeks: [longAgo] },
        // Nothing made from what she told in Ops is noted: its words stay.
        moving: `brain:${ids.team}`,
        whileMoving: { claims: 1, weeks: [longAgo], words: [lastCited.text] },
        givenAgain: `brain:${ids.team}`,
        afterMove: {
          claims: 1,
          weeks: [longAgo],
          words: ["Zendesk receives the tickets."],
        },
        last: `brain:${ids.team}`,
        afterLast: { claims: 1, weeks: [longAgo] },
        givenAfterLast: `brain:${ids.team}`,
      });
    });

    it("dates a drawing by when each it rests on approved, though their ids name what every object has", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await newTeam(
        ["lea", "max", "mia", "mo", "noor", "pim", "rik", "sam"],
        undefined,
        { pim: "toString", rik: "constructor" }
      );
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      /** Draws whatever is due, the rota from Lea alone, then gives the team. */
      const drawn = async () => {
        await answeringWith(
          (requests) =>
            JSON.stringify(requests.at(-1)?.body ?? null).includes(
              "planning the rota"
            )
              ? drawingReply({
                  steps: [{ text: "Plan the rota.", by: [ids.lea] }],
                })
              : ticketsFrom(tellers),
          async () => {
            for (let round = 0; round < 5; round += 1) {
              // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm draws them
              if ((await store.drawNext()) === null) {
                return;
              }
            }
          }
        );
        await intake(ids, [zendeskClaim], backs);
      };
      await drawn();
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(
        ({ drawn: drawing }) => drawing?.from.includes(ids.max) === true
      );
      if (tickets === undefined) {
        throw new Error("The tickets weren't drawn");
      }
      const work = await intakeIds.workflow(ids.team, tickets.id);
      /** The week its drawing rests on, and how often it says. */
      const heard = async () => {
        const drawings = await store.standingDrawings();
        const standing = drawings.find(({ workflow }) => workflow === work);
        const [volume] = standing?.drawing.volumes ?? [];
        return {
          heard: standing?.heard,
          volume: volume === undefined ? null : [volume.low, volume.high],
        };
      };
      const fresh = await heard();
      const agreed = await agreedLongAgo();
      const old = await heard();
      // "constructor" says something new of it, today.
      await agree(
        ids.rik,
        [fact("r1", "step", "Merges a duplicate into the ticket it repeats.")],
        1
      );
      await drawn();
      const toldAgain = await heard();
      const today = isoWeekOf(new Date().toISOString());
      expect({ fresh, old, toldAgain }).toStrictEqual({
        fresh: { heard: today, volume: [30, 50] },
        old: { heard: isoWeekOf(agreed.get(ids.max) ?? ""), volume: [30, 50] },
        toldAgain: { heard: today, volume: [30, 50] },
      });
    });

    it("keeps a drawing as old as it was once drawing it again is given up, and never checks a line approved since", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      await answering(
        [ticketsFrom(tellers)],
        async () => await store.drawNext()
      );
      await intake(ids, [zendeskClaim], backs);
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(
        ({ drawn: drawing }) => drawing?.from.includes(ids.max) === true
      );
      if (tickets === undefined) {
        throw new Error("The tickets weren't drawn");
      }
      const work = await intakeIds.workflow(ids.team, tickets.id);
      const admin = await signedInApi(idp, "admin");
      const agreed = await agreedLongAgo();
      const longAgo = isoWeekOf(agreed.get(ids.max) ?? "");
      // Rik tells it again, today.
      const told = "Checks the queue again in the afternoon.";
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "step", told),
        ],
        1
      );
      /** Its team given to the Brain: what its Knowledge tab and drawing say then, and whether the check saw Rik's new line. */
      const given = async () => {
        let shown = false;
        const { gave } = await intake(ids, [zendeskClaim], (part, lines) => {
          shown ||= lines.includes(told);
          return backs(part, lines);
        });
        const [known, drawings] = await Promise.all([
          admin.api.brain.work(work),
          store.standingDrawings(),
        ]);
        return {
          gave: gave === `brain:${ids.team}`,
          freshness: known.freshness,
          heard: drawings.find(({ workflow }) => workflow === work)?.heard,
          shown,
        };
      };
      // Drawing it again fails, every try, until it is given up: the
      // drawing before stays, and its team is given to the Brain.
      const tried: (string | null)[] = [];
      await answeringWith(
        () => ({ status: 400, errorType: "invalid_request_error" }),
        async () => {
          for (let index = 0; index < 16; index += 1) {
            // oxlint-disable-next-line no-await-in-loop -- one try at a time, a day apart
            const item = await store.drawNext(Date.now() + index * dayMs);
            if (item === null) {
              return;
            }
            tried.push(item);
          }
        }
      );
      const givenUp = await given();
      // Drawn again, today: from what Rik told.
      await store.drawWorkAgain(tickets.id, { type: "system" });
      await answering(
        [ticketsFrom(tellers)],
        async () => await store.drawNext()
      );
      const redrawn = await given();
      expect({ tried, givenUp, redrawn }).toStrictEqual({
        tried: Array.from({ length: 12 }, () => `work:${tickets.id}`),
        givenUp: {
          gave: true,
          freshness: "old",
          heard: longAgo,
          shown: false,
        },
        redrawn: {
          gave: true,
          freshness: "recent",
          heard: isoWeekOf(new Date().toISOString()),
          shown: true,
        },
      });
    });

    it("dates a drawing by what the Brain's drawing keeps alone", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      await answering(
        [ticketsFrom(tellers)],
        async () => await store.drawNext()
      );
      await intake(ids, [zendeskClaim], backs);
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(
        ({ drawn: drawing }) => drawing?.from.includes(ids.max) === true
      );
      if (tickets === undefined) {
        throw new Error("The tickets weren't drawn");
      }
      const work = await intakeIds.workflow(ids.team, tickets.id);
      const agreed = await agreedLongAgo();
      const longAgo = isoWeekOf(agreed.get(ids.max) ?? "");
      // Rik says one thing today, all he says now.
      const told = "Merges a duplicate into the ticket it repeats.";
      await agree(ids.rik, [fact("r1", "step", told)], 1);
      /** Its drawing drawn again as `reply` and checked by `judge`: the week it rests on, and how often and how long it says. */
      const drawnAs = async (reply: ProviderReply, judge: PartJudge) => {
        await store.drawWorkAgain(tickets.id, { type: "system" });
        await answering([reply], async () => await store.drawNext());
        await intake(ids, [zendeskClaim], judge);
        const drawings = await store.standingDrawings();
        const standing = drawings.find(({ workflow }) => workflow === work);
        const [volume] = standing?.drawing.volumes ?? [];
        return {
          heard: standing?.heard,
          volume: volume === undefined ? null : [volume.low, volume.high],
          takes:
            standing?.drawing.takes === null ||
            standing?.drawing.takes === undefined
              ? null
              : [
                  standing.drawing.takes.quickest,
                  standing.drawing.takes.longest,
                ],
        };
      };
      const redrawn = async (reply: ProviderReply, judge: PartJudge) => {
        const { heard } = await drawnAs(reply, judge);
        return heard;
      };
      /** Rik's line backs only what `his` says; no line backs the step "Sort the queue.". */
      const only =
        (his: (part: string) => boolean): PartJudge =>
        (part, lines) =>
          !part.startsWith("Sort the queue") &&
          (lines.includes(told) ? his(part) : backs(part, lines));
      const theFive = tellers.filter((person) => person !== ids.rik);
      // His line backs a case after a step the drawing leaves out, the
      // other way of that step, and his own count, beside the team's
      // count of the five.
      const sideways = await redrawn(
        drawingReply({
          steps: [
            {
              text: "Sort the queue.",
              by: tellers,
              other: "Group the queue by customer.",
              other_by: [ids.rik],
              why: "place",
            },
            { text: "Open the ticket.", by: tellers },
          ],
          notes: [
            {
              kind: "differently",
              text: "the ticket is a duplicate",
              detail: "Merge it.",
              by: [ids.rik],
              after: 0,
              out_of_ten: 2,
              out_of_ten_by: [{ person: ids.rik, out_of_ten: 2 }],
            },
          ],
          numbers: [
            ...theFive.map((person) => ({
              person,
              quiet: 30,
              busy: 50,
              of: "team",
              per: "week",
              minutes: [-1, 12, -1],
            })),
            { person: ids.rik, quiet: 4, busy: 6, of: "me", per: "week" },
          ],
        }),
        only((part) => part !== "Open the ticket.")
      );
      // Nobody gives the team's count, and his own is more than one
      // person could do in a week.
      const unfit = await redrawn(
        drawingReply({
          steps: [{ text: "Open the ticket.", by: tellers }],
          numbers: [
            {
              person: ids.rik,
              quiet: 1000,
              busy: 1000,
              of: "me",
              per: "week",
              minutes: [-1, 60, -1],
            },
          ],
        }),
        only((part) => part.startsWith("They themselves do"))
      );
      // His line backs a step it keeps.
      const kept = await redrawn(
        ticketsFrom(tellers),
        only(() => true)
      );
      // The five give one end of a range, Rik, today, only the other: his
      // dates it only where the drawing shows his number, as the high end
      // or equal to the low; below the low, it shows the low alone.
      const ranged = async (
        five: Record<string, unknown>,
        his: Record<string, unknown>,
        part: string
      ) =>
        await drawnAs(
          drawingReply({
            steps: [{ text: "Open the ticket.", by: tellers }],
            numbers: [
              ...theFive.map((person) => ({
                person,
                quiet: -1,
                busy: -1,
                per: "week",
                ...five,
              })),
              { person: ids.rik, quiet: -1, busy: -1, per: "week", ...his },
            ],
          }),
          only((said) => said.includes(part))
        );
      /** The whole team's count: the five's quiet weeks, Rik's busy one. */
      const teamCount = async (busy: number) =>
        await ranged(
          { quiet: 50, of: "team" },
          { busy, of: "team" },
          "busy week"
        );
      /** Their own counts: the five's quiet weeks, Rik's busy one. */
      const ownCount = async (busy: number) =>
        await ranged({ quiet: 4, of: "me" }, { busy, of: "me" }, "busy week");
      /** How long one takes: the five's quickest, Rik's longest. */
      const howLong = async (longest: number) =>
        await ranged(
          { of: "team", minutes: [10, -1, -1] },
          { of: "team", minutes: [-1, -1, longest] },
          "at the longest"
        );
      const ends = {
        teamBelow: await teamCount(30),
        teamEqual: await teamCount(50),
        teamAbove: await teamCount(80),
        ownBelow: await ownCount(2),
        ownAbove: await ownCount(6),
        takesBelow: await howLong(5),
        takesAbove: await howLong(20),
      };
      const today = isoWeekOf(new Date().toISOString());
      expect({ sideways, unfit, kept, ends }).toStrictEqual({
        sideways: longAgo,
        unfit: longAgo,
        kept: today,
        ends: {
          teamBelow: range(longAgo, [50, 50]),
          teamEqual: range(today, [50, 50]),
          teamAbove: range(today, [50, 80]),
          ownBelow: range(longAgo, [4, 4]),
          ownAbove: range(today, [4, 6]),
          takesBelow: range(longAgo, null, [10, 10]),
          takesAbove: range(today, null, [10, 20]),
        },
      });
    });

    it("keeps a claim's words, backers and week as they were while someone withdraws during its team's intake, gives the team again with its new words, and lets a claim resting on someone who withdraws meanwhile fall", async () => {
      const store = onboardingStore(env);
      // Ada too: seven who tell their own work hold the team's claims
      // still once she withdraws.
      const ids: Ids = await eightTeam();
      await mapped(ids, { map: rotaOnly(ids) });
      await sevenTold(ids);
      await agree(ids.ada, [fact("a1", "step", "Answers the chat.")]);
      await intake(ids);
      const agreed = await agreedLongAgo();
      /** The team's claims' words, whom they rest on, and their weeks. */
      const claimed = async () => {
        const claims = await store.standingClaims();
        const own = claims.filter(({ team }) => team === ids.team);
        const heard = await claimWeeks(own);
        const backers = await runInDurableObject(store, (_instance, state) =>
          state.storage.sql
            .exec<{ person: string }>(
              "SELECT DISTINCT s.person FROM brain_sent s JOIN brain_claims c ON c.record = s.record WHERE c.team = ? AND c.erase = 0 ORDER BY s.person",
              ids.team
            )
            .toArray()
            .map(({ person }) => person)
        );
        return {
          claims: own.length,
          texts: own.map(({ text }) => text),
          backers,
          weeks: heard,
        };
      };
      const before = await claimed();
      // Rik says it too, today: the newest, it would rest on him.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", "Tickets arrive in Zendesk."),
        ],
        1
      );
      const rikAgreed = await runInDurableObject(
        store,
        (_instance, state) =>
          state.storage.sql
            .exec<{ agreed_at: string }>(
              "SELECT agreed_at FROM interview_states WHERE person = ?",
              ids.rik
            )
            .one().agreed_at
      );
      // Put in other words this time, citing his line last.
      const reworded = {
        ...zendeskClaim,
        text: "Zendesk receives the tickets.",
        cites: zendeskSaid.toReversed(),
      };
      /** The team's intake, `person` withdrawing while its claims are put together. */
      const withdrawing = async (person: string) => {
        const reply = claimsReply([reworded]);
        let withdrew = false;
        const { result } = await answeringWith(
          async (requests) => {
            if (!withdrew) {
              withdrew = true;
              await interviewOf(await openLink(person)).withdraw();
            }
            return reply(requests);
          },
          async () => await store.intakeNext()
        );
        return result;
      };
      /** The team's next intake, once `wait` (ms) is over: what it gave, and how many calls it made. */
      const nextIntake = async (wait = 0) => {
        const { gave, requests } = await intake(
          ids,
          [reworded],
          undefined,
          undefined,
          Date.now() + wait
        );
        return { gave, calls: requests.length };
      };
      // Ada, whose facts it holds but whom the claim doesn't rest on,
      // withdraws meanwhile.
      const during = await withdrawing(ids.ada);
      const meanwhile = await claimed();
      // Tried again as a failed intake is: not at once, ahead of every
      // other team, but once its wait is over.
      const waits = await nextIntake();
      const { gave: again } = await nextIntake(30 * 60_000);
      const after = await claimed();
      // Rik, whom it rests on now, says one thing more, and withdraws
      // while the intake that brings runs.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", "Tickets arrive in Zendesk."),
          fact("r3", "step", "Answers the oldest ticket first."),
        ],
        2
      );
      const fell = await withdrawing(ids.rik);
      const withdrawn = await claimed();
      expect({
        before,
        during,
        meanwhile,
        waits,
        again,
        after: { ...after, rik: after.backers.includes(ids.rik) },
        fell,
        withdrawn,
      }).toStrictEqual({
        before: {
          claims: 1,
          texts: [zendeskClaim.text],
          backers: before.backers,
          weeks: [isoWeekOf(agreed.get(ids.max) ?? "")],
        },
        during: `brain:${ids.team}`,
        // As it was: its words, whom it rests on and its week together.
        meanwhile: before,
        waits: { gave: null, calls: 0 },
        again: `brain:${ids.team}`,
        // Its new words replace the old.
        after: {
          claims: 1,
          texts: [reworded.text],
          backers: after.backers,
          weeks: [isoWeekOf(rikAgreed)],
          rik: true,
        },
        fell: `brain:${ids.team}`,
        withdrawn: { claims: 0, texts: [], backers: [], weeks: [] },
      });
    });

    it("gives a team again what the others told though its last intake try was made from someone taken off the list meanwhile", async () => {
      const { team, rikWeek, result } = await lastTryWhile(async (ids) => {
        const store = onboardingStore(env);
        const { roster } = await store.view();
        if (roster === null) {
          throw new Error("There is no list");
        }
        await store.saveRoster(
          {
            ...roster,
            people: roster.people.filter(({ id }) => id !== ids.ada),
          },
          { type: "system" }
        );
      });
      expect(result).toStrictEqual({
        last: `brain:${team}`,
        // Never settled with what Rik told unnoted: given at once.
        next: `brain:${team}`,
        weeks: [rikWeek],
      });
    });

    it("gives a team again what the others told though its last intake try was made from someone who withdrew or deleted their interview meanwhile", async () => {
      const withdrawn = await lastTryWhile(async (ids) => {
        await interviewOf(await openLink(ids.ada)).withdraw();
      });
      const deleted = await lastTryWhile(async (ids) => {
        await interviewOf(await openLink(ids.ada)).delete();
      });
      expect([withdrawn, deleted].map(({ result }) => result)).toStrictEqual(
        [withdrawn, deleted].map(({ team, rikWeek }) => ({
          last: `brain:${team}`,
          next: `brain:${team}`,
          weeks: [rikWeek],
        }))
      );
    });

    it("gives a team again what the others told though its last intake try was made from a drawing of someone who moved to another team and then withdrew, deleted their interview or left the list meanwhile", async () => {
      const withdrawn = await formerTeamLastTryWhile(async (ids) => {
        await interviewOf(await openLink(ids.ada)).withdraw();
      });
      const deleted = await formerTeamLastTryWhile(async (ids) => {
        await interviewOf(await openLink(ids.ada)).delete();
      });
      const offList = await formerTeamLastTryWhile(async (ids) => {
        const store = onboardingStore(env);
        const { roster } = await store.view();
        if (roster === null) {
          throw new Error("There is no list");
        }
        await store.saveRoster(
          {
            ...roster,
            people: roster.people.filter(({ id }) => id !== ids.ada),
          },
          { type: "system" }
        );
      });
      const runs = [withdrawn, deleted, offList];
      expect(
        runs.map(({ fromHer, last, next }) => ({ fromHer, last, next }))
      ).toStrictEqual(
        runs.map(({ team }) => ({
          fromHer: true,
          last: `brain:${team}`,
          // Never settled with what the others told unnoted: given at once.
          next: `brain:${team}`,
        }))
      );
    });

    it("keeps a team due for what comes in the very millisecond it was due at, during its last intake try", async () => {
      const { team, result } = await lastTryWhile(async (ids) => {
        // Rik tells one thing more as its claims are put together, on a
        // clock that doesn't move.
        await agree(
          ids.rik,
          [
            fact("r1", "step", "Checks the queue at noon."),
            fact("r2", "system", "Tickets arrive in Zendesk."),
            fact("r3", "step", "Answers the oldest ticket first."),
          ],
          2
        );
      }, Date.now());
      expect({ last: result.last, next: result.next }).toStrictEqual({
        last: `brain:${team}`,
        next: `brain:${team}`,
      });
    });

    it("gives a team at once though someone of another team withdraws during its intake", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await newTeam([
        "lea",
        "max",
        "mia",
        "mo",
        "noor",
        "pim",
        "rik",
        "sam",
        "bo",
      ]);
      // Bo is in Billing, a team of his own.
      const { roster } = await store.view();
      if (roster === null) {
        throw new Error("No list was saved");
      }
      const billing = `${ids.team}-billing`;
      await store.saveRoster(
        {
          teams: [
            ...roster.teams,
            { id: billing, name: "Billing", lead: null, does: "", off: false },
          ],
          people: roster.people.map((person) =>
            person.id === ids.bo ? { ...person, team: billing } : person
          ),
        },
        { type: "system" }
      );
      await mapped(ids, { map: rotaOnly(ids) });
      await sevenTold(ids);
      await agree(ids.bo, [fact("b1", "step", "Sends the invoices.")]);
      let withdrew = false;
      const reply = claimsReply([zendeskClaim]);
      const { result: gave } = await answeringWith(
        async (requests) => {
          if (!withdrew) {
            withdrew = true;
            await interviewOf(await openLink(ids.bo)).withdraw();
          }
          return reply(requests);
        },
        async () => await store.intakeNext()
      );
      const claims = await store.standingClaims();
      // Nothing of Ops is due again: no model is asked again.
      const { requests: again } = await intake(
        ids,
        [zendeskClaim],
        undefined,
        undefined,
        Date.now() + 30 * 60_000
      );
      expect({
        gave,
        claims: claims
          .filter(({ team: of }) => of === ids.team)
          .map(({ text }) => text),
        again: again.length,
      }).toStrictEqual({
        gave: `brain:${ids.team}`,
        claims: [zendeskClaim.text],
        again: 0,
      });
    });

    it.each(["settlement", "restart"])(
      "hands a standing drawing back under a fresh key on %s after the removal reply is lost",
      async (recovery) => {
        const store = onboardingStore(env);
        const ids = await sevenTeam();
        await mapped(ids);
        await sevenTold(ids);
        const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
        await answering(
          [ticketsFrom(tellers, "Open the ticket in Xenocobalt.")],
          async () => await store.drawNext()
        );
        await intake(ids, [zendeskClaim], backs);
        await handOverNow();
        const drawing = async () => {
          const drawings = await onboardingStore(env).standingDrawings();
          return drawings.find(({ team }) => team === ids.team);
        };
        const original = await drawing();
        if (!original) {
          throw new Error("Missing drawing");
        }
        const brain = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
        const key = `drawing:${original.source}`;
        const reader = { person: "member", groups: ["company", "members"] };
        await expect(
          brain.readCurrent({ reader, sources: [key] })
        ).resolves.toHaveLength(1);
        const device = await openLink(ids.rik);
        const lost = objectAnswering(
          env.BRAIN_STORE,
          "removeSources",
          async (remove, request) => {
            await remove(request);
            throw new Error("Lost removal reply");
          }
        );
        await withEnv({ stub: store }, { BRAIN_STORE: lost }, async () => {
          await expect(
            outcome(interviewOf(device).withdraw())
          ).resolves.not.toBe("ok");
        });
        await expect(
          brain.readCurrent({ reader, sources: [key] })
        ).resolves.toHaveLength(0);
        if (recovery === "restart") {
          await restartOnboarding();
        }
        await settleOnboardingBrain(env);
        await handOverNow();
        const recovered = await drawing();
        expect(recovered?.source).not.toBe(original.source);
        await expect(brain.keyState(key)).resolves.toBe("erased");
        const pack = await recallFrom(brain, {
          reader,
          question: "Xenocobalt",
          budget: { tokens: 4000 },
        });
        expect(pack.items.map(({ source }) => source)).toContain(
          `drawing:${recovered?.source}`
        );
      }
    );

    it("refuses a failed removal and excludes the drawing and its routine while erasure is owed", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      // A word of its own: the drawing alone holds it.
      await answering(
        [ticketsFrom(tellers, "Open the ticket in Xenocobalt.")],
        async () => await store.drawNext()
      );
      await intake(ids, [zendeskClaim], backs);
      await handOverNow();
      const member = await signedInApi(idp, "user");
      // They put right, for themselves, how long one takes as the drawing
      // says it: a fact the Brain then holds two ways, theirs and the
      // drawing's.
      const noted = await store.standingDrawings();
      const drawing = noted.find(({ team: of }) => of === ids.team);
      const wrong = await runInDurableObject(
        inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
        (_instance, state) =>
          state.storage.sql
            .exec<{ entity: string; memory: string }>(
              "SELECT e.id AS entity, m.id AS memory FROM memories m JOIN entities e ON m.entity = e.row WHERE m.source = ? AND m.attribute = 'duration'",
              `drawing:${drawing?.source ?? ""}`
            )
            .one()
      );
      const right = await member.api.brainMemories.correct({
        wrong: { store: "shared", ...wrong },
        right: "Handling new tickets takes 24 minutes.",
        change: crypto.randomUUID(),
      });
      const people = [...tellers, ids.lea, ids.sam];
      /** What the recall before `question` and the model's own search of it are handed. */
      const handedFor = async (question: string) => {
        const chats = await personalChatsOf(
          member.userId,
          toolStep("searchBrain", { question }),
          says("They come in through Zendesk.")
        );
        const { chat, ask } = await chats.newChat();
        await ask(question);
        const [recall] = await toolResults(chats.stub, chat.id, {
          recalls: true,
        });
        const calls = await toolResults(chats.stub, chat.id);
        const search = calls.find(({ tool }) => tool === "searchBrain");
        return { recall: recall?.text, search: search?.text };
      };
      /** What is handed over of how tickets come in, marked. */
      const handed = async () => {
        const { recall, search } = await handedFor(
          "How are new tickets handled in Zendesk?"
        );
        return {
          recall: markedIn(recall, people),
          search: markedIn(search, people),
        };
      };
      /** Which sides of how long one takes a pack (a tool result's `text`) holds, and whether as contested. */
      const sides = (text: string | undefined) => {
        const pack = sidesSchema.parse(readResult(text).returned);
        const memories = new Set(pack.memories.map(({ memory }) => memory));
        return {
          drawings: memories.has(wrong.memory),
          theirs: memories.has(right?.memory ?? ""),
          contested: pack.contested.map((each) =>
            each.memories.every((memory) => memories.has(memory))
          ),
          marked: pack.memories.some(({ contested }) => contested),
        };
      };
      /**
       * What the recall and the search say they didn't find of the
       * drawing's own word, and whether they were cut short.
       */
      const missing = async () => {
        const { recall, search } = await handedFor(
          'How are new tickets opened in "Xenocobalt"?'
        );
        return [recall, search].map((text) =>
          missingSchema.parse(readResult(text).returned)
        );
      };
      /** What is handed over of how long one takes. */
      const disputed = async () => {
        const { recall, search } = await handedFor(
          "How long does handling new tickets take in Zendesk?"
        );
        return { recall: sides(recall), search: sides(search) };
      };
      // Not the team's: a document stays, never marked.
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: "Zendesk export: every new ticket from Zendesk, each night.",
        readers: { kind: "everyone" },
      });
      const fresh = await handed();
      const disputedFresh = await disputed();
      const missingFresh = await missing();
      const device = await openLink(ids.rik);
      await withRemovalsRefused(async () => {
        await expect(outcome(interviewOf(device).withdraw())).resolves.not.toBe(
          "ok"
        );
        const standingDrawings = await store.standingDrawings();
        expect(
          standingDrawings.some(({ source }) => source === drawing?.source)
        ).toBeTruthy();
        await expect(handed()).resolves.toStrictEqual(fresh);
      });
      // Removal succeeds on retry. Fail both the inline erase and the
      // request's drain, so only the clock can settle the debt.
      const failing = erasuresFailing();
      await withEnv(
        { stub: store },
        { BRAIN_STORE: failing.BRAIN_STORE },
        async () => {
          await interviewOf(device, failing).withdraw();
        }
      );
      const owed = async () => {
        const entries = await store.owedErasures({ claims: true });
        return entries.some(
          (entry) =>
            entry.kind === "drawing" && entry.source === drawing?.source
        );
      };
      await expect(owed()).resolves.toBeTruthy();
      const falling = await handed();
      const disputedFalling = await disputed();
      const missingFalling = await missing();
      await settleOnboardingBrain(env);
      await expect(owed()).resolves.toBeFalsy();
      await expect(handed()).resolves.toStrictEqual(falling);
      // The claim, the drawing and its routine, none old; and the
      // document, never marked.
      const standing = {
        claim: [false],
        drawing: [false],
        routine: [false],
        upload: [false],
        note: null,
        told: false,
      };
      // The drawing no longer stands: neither it nor its routine is
      // handed over, and nothing is said to be old.
      const withheld = { ...standing, drawing: [], routine: [] };
      // A private correction found by its own words stays readable.
      // It no longer cites the drawing or competes with the lost report.
      const bothSides = {
        drawings: true,
        theirs: true,
        contested: [true],
        marked: true,
      };
      const privateOnly = {
        drawings: false,
        theirs: true,
        contested: [],
        marked: false,
      };
      // Its words found while it stands; once it no longer does, not
      // found, as if it had never been there ("open" too, of its step):
      // it took no room either.
      const found = { notFound: [], truncated: false };
      const notFound = {
        notFound: ["Xenocobalt", "opened", "xenocobalt"],
        truncated: false,
      };
      expect({
        fresh,
        falling,
        disputedFresh,
        disputedFalling,
        missingFresh,
        missingFalling,
      }).toStrictEqual({
        fresh: { recall: standing, search: standing },
        falling: { recall: withheld, search: withheld },
        disputedFresh: { recall: bothSides, search: bothSides },
        disputedFalling: { recall: privateOnly, search: privateOnly },
        missingFresh: [found, found],
        missingFalling: [notFound, notFound],
      });
    });

    // The literal question now finds both the drawing and its routine
    // by meaning. A resolved search can also find the routine by words.
    const resolved = "How are new tickets opened in Xenocobalt?";

    it.each([
      {
        analysis: "the literal question",
        reply: recallDecision("search", null),
        resolvedSearch: false,
      },
      {
        analysis: "the same words",
        reply: recallDecision("search", thinQuestion),
        resolvedSearch: false,
      },
      {
        analysis: "a search of its own",
        reply: recallDecision("search", resolved),
        resolvedSearch: true,
      },
      {
        analysis: "a second pass already in progress",
        duringSearch: true,
        reply: recallDecision("search", resolved),
        resolvedSearch: true,
      },
      { analysis: "a failure", reply: { status: 500 }, resolvedSearch: false },
      {
        analysis: "no answer in time",
        reply: { hang: true },
        resolvedSearch: false,
      },
    ] satisfies {
      analysis: string;
      duringSearch?: boolean;
      reply: ProviderReply;
      resolvedSearch: boolean;
    }[])(
      "withholds a drawing withdrawn during planning or the resolved search ($analysis)",
      async (scenario) => {
        const { reply, resolvedSearch } = scenario;
        const duringSearch = "duringSearch" in scenario;
        const store = onboardingStore(env);
        const ids: Ids = await sevenTeam();
        await mapped(ids);
        await sevenTold(ids);
        const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
        await answering(
          [ticketsFrom(tellers, "Open the ticket in Xenocobalt.")],
          async () => await store.drawNext()
        );
        await intake(ids, [zendeskClaim], backs);
        // A passage and its routine must each independently match. Give
        // both the literal question's vector through the bulk embedder.
        const brain = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
        const vector = await questionVectorIn(thinQuestion);
        const model = await embedderModel();
        const embedder = objectAnswering(
          env.EMBEDDER,
          "embedBulk",
          async (_own, batch) =>
            await Promise.resolve(
              z
                .array(z.string())
                .parse(batch)
                .map((text) => ({
                  kind: "embedded",
                  model,
                  vector: text.includes("Xenocobalt")
                    ? vector
                    : vector.map((value) => -value),
                }))
            )
        );
        await withEnv({ stub: brain }, { EMBEDDER: embedder }, async () => {
          await handOverNow();
          await brainWorkedNow();
        });
        const noted = await store.standingDrawings();
        const drawing = noted.find(({ team }) => team === ids.team);
        if (!drawing) {
          throw new Error("Missing the team's drawing");
        }
        const member = await signedInApi(idp, "user");
        const chats = await personalChatsOf(member.userId);
        const device = await openLink(ids.rik);
        const defers = "status" in reply || "hang" in reply;
        let analyses = 0;
        const withdraw = async () => await interviewOf(device).withdraw();
        await answeringProvider(() => says("Noted."), {
          answerAnalysis: async () => {
            analyses += 1;
            if (analyses === 3) {
              return recallDecision("skip");
            }
            if (analyses === 1 || (defers && analyses !== 4)) {
              return recallDecision("search", null);
            }
            if (analyses === 4 && !duringSearch) {
              await withdraw();
            }
            return reply;
          },
        });
        // Measure the standing result separately. A turn that has already
        // replayed the drawing must stop when that history is revoked.
        const baseline = await chats.newChat();
        const topic = "How are new tickets handled in Zendesk?";
        await baseline.ask(topic);
        await baseline.ask(thinQuestion);
        const before = await toolResults(chats.stub, baseline.chat.id, {
          recalls: true,
        });
        const { chat, ask } = await chats.newChat();
        await ask(topic);
        if (duringSearch) {
          const pause = { reached: false, released: false };
          await withEnv(
            chats,
            {
              BRAIN_STORE: objectAnswering(
                env.BRAIN_STORE,
                "find",
                async (own, req, ...rest) => {
                  if (
                    !pause.reached &&
                    typeof req === "object" &&
                    req !== null &&
                    "links" in req &&
                    req.links === "shared" &&
                    "question" in req &&
                    req.question === resolved
                  ) {
                    pause.reached = true;
                    while (!pause.released) {
                      // oxlint-disable-next-line no-await-in-loop -- resume when the withdrawal completes in its own request
                      await scheduler.wait(1);
                    }
                  }
                  return await own(req, ...rest);
                }
              ),
            },
            async () => {
              const turn = ask(thinQuestion);
              try {
                await vi.waitFor(() => {
                  if (!pause.reached) {
                    throw new Error("The resolved search hasn't started");
                  }
                });
                await withdraw();
              } finally {
                pause.released = true;
                await turn;
              }
            }
          );
        } else {
          await ask(thinQuestion);
        }
        if (defers) {
          // Search again once the planner recovers. The withdrawn drawing
          // must still stay out.
          await ask(thinQuestion);
        }
        const drawings = await store.standingDrawings();
        const stands = drawings.filter(({ team }) => team === ids.team).length;
        const recalls = await toolResults(chats.stub, chat.id, {
          recalls: true,
        });
        expect(recalls).toHaveLength(1);
        const people = [...tellers, ids.lea, ids.sam];
        const standingPack = packSchema.parse(
          readResult(before[1]?.text).returned
        );
        const routine = standingPack.memories.filter(
          ({ source }) => source === `drawing:${drawing.source}`
        );
        expect(routine.length).toBeGreaterThan(0);
        expect(routine.some(({ match }) => match === undefined)).toBe(
          resolvedSearch
        );
        const [, standing, falling] = [...before, ...recalls].map(
          ({ text }) => {
            const marked = markedIn(text, people);
            return { drawing: marked.drawing, routine: marked.routine };
          }
        );
        expect({ analyses, stands, standing, falling }).toStrictEqual({
          analyses: defers ? 5 : 4,
          stands: 0,
          standing: { drawing: [false], routine: [false] },
          falling: { drawing: [], routine: [] },
        });
      }
    );

    it("needs no onboarding read for a chat's first question that finds only the team's claim by its meaning: the decision precedes the search", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      await answering(
        [ticketsFrom(tellers)],
        async () => await store.drawNext()
      );
      await intake(ids);
      await handOverNow();
      const claims = await store.standingClaims();
      const claim = claims.find(({ team }) => team === ids.team);
      if (claim === undefined) {
        throw new Error("The team's claim wasn't given");
      }
      // No word of it, nor any stop word: found by its meaning alone, so
      // the first pass is thin, and a second would have room.
      const question = "Quokka zyxt?";
      await brainWorkedNow();
      const brain = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
      // The test model's own vector of it, put as the Brain's queue
      // embedded it, gives way to the question's (`meantAs`).
      await runInDurableObject(brain, (_instance, state) => {
        state.storage.sql.exec(
          "DELETE FROM vector_codes WHERE chunk IN (SELECT chunks.row FROM chunks JOIN source_versions ON source_versions.row = chunks.version_row WHERE source_versions.source = ?)",
          `claim:${claim.source}`
        );
      });
      await meantAs(
        brain,
        { producer: "claim", id: claim.source },
        1,
        question
      );
      const member = await signedInApi(idp, "user");
      const chats = await personalChatsOf(
        member.userId,
        says("Hello."),
        says("I can't say.")
      );
      // The question's embedder loaded, in a chat of its own.
      const warmUp = await chats.newChat();
      await warmUp.ask("Warm-up.");
      const { chat, ask } = await chats.newChat();
      await withEnv(
        chats,
        { ONBOARDING: undefined },
        async () => await ask(question)
      );
      const [recall] = await toolResults(chats.stub, chat.id, {
        recalls: true,
      });
      expect({
        failed: recall?.isError,
        claim: recall?.text.includes(claim.text),
      }).toStrictEqual({ failed: false, claim: true });
    });

    it("hands nothing over, and marks nothing, when the Brain answers after the recall's time", async () => {
      const store = onboardingStore(env);
      const ids: Ids = await sevenTeam();
      await mapped(ids);
      await sevenTold(ids);
      const tellers = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim, ids.rik];
      await answering(
        [ticketsFrom(tellers)],
        async () => await store.drawNext()
      );
      await intake(ids);
      await handOverNow();
      const member = await signedInApi(idp, "user");
      // Their own: a recall handing it over marks the chat
      // (chat/private-reads.ts).
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: "My own Zendesk tickets are handled every evening.",
        readers: { kind: "owner", personId: member.userId },
      });
      await brainWorkedNow();
      const chats = await personalChatsOf(
        member.userId,
        says("I can't say."),
        says("Noted.")
      );
      const { chat, ask } = await chats.newChat();
      const held = Promise.withResolvers<boolean>();
      let asked = 0;
      // The shared store answers only once the turn went on without it.
      await withEnv(
        chats,
        {
          BRAIN_STORE: objectAnswering(
            env.BRAIN_STORE,
            "find",
            async (own, ...args) => {
              asked += 1;
              // Read in the chat's own turn; only its answer waits.
              const heard = await own(...args);
              await held.promise;
              return heard;
            }
          ),
        },
        async () => {
          await ask("How are new tickets handled in Zendesk?");
        }
      );
      const object = chatObjectOf(chats.stub, chat.id);
      // Answered late, from within the chat's own object, and the chat
      // goes on to its next turn: the recall the first turn let go of
      // hands nothing over meanwhile, nor marks the chat.
      await runInDurableObject(object, () => {
        held.resolve(true);
      });
      chats.provider.analysisReplies.push(recallDecision("skip"));
      await ask("Thanks!");
      const [recall] = await toolResults(chats.stub, chat.id, {
        recalls: true,
      });
      expect({
        asked,
        failed: recall?.isError,
        told: recall?.text.includes("The recall took too long."),
        private: await object.isPrivateRead(),
      }).toStrictEqual({
        asked: 2,
        failed: true,
        told: true,
        private: false,
      });
    });
  }
);
