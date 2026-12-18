import { nameKey } from "@grasp-os/shared/thinking";
import { isoWeekOf } from "@grasp-os/shared/work-knowledge";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addSource } from "../src/brain-next.ts";
import { intakeIds } from "../src/onboarding/brain-intake.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  chatObjectOf,
  personalChatsOf,
  readResult,
  says,
  toolResults,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import { handOverNow } from "./brain-next-interviews-harness.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { answering as objectAnswering, withEnv } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import {
  answering,
  answeringWith,
  eachAloneInTheStore,
  interviewOf,
} from "./interview-link.ts";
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
  zendeskClaim,
  zendeskSaid,
} from "./onboarding-team.ts";
import type { Ids } from "./onboarding-team.ts";
import { signedInApi } from "./sign-in.ts";

// How old what a piece of work rests on is (packages/shared/src/
// work-knowledge.ts, the week the onboarding notes with each claim and
// drawing it gives the Brain: brain-intake.ts `intakeOf`), through the
// onboarding as it draws the work and gives it to the Brain, its Knowledge
// tab, and what a chat's model is told of its hours in a real turn
// (`show_thinking`), and of the team's claims, drawings and routines it is
// handed from the Brain (brain-search.ts `oldSourcesOf`), by the recall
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
//   rests on that the check finds backs none of it, or a newer drawing
//   whose intake waits or failed.
// - New evidence of a sixth person not counting, though only five are
//   counted for a part or a claim, or counting only in one order of what
//   the model cites.
// - A claim of a team whose work isn't drawn never dated.
// - A day, or a week, told to the model.
// - Someone's newer agreement marking new what doesn't rest on them.
// - Anything but a team's claim, drawing or routine marked old.
// - What is old answering after the recall's time, and the recall then
//   handing over, and marking the chat, after all.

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
 * of them. Nothing else changes, so nothing is due that wasn't. When each
 * agreed then is returned, by person.
 */
const agreedLongAgo = async (): Promise<Map<string, string>> =>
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

/** A drawing the model answers with. */
const drawingReply = (value: unknown): ProviderReply => ({
  text: JSON.stringify(value),
  inputTokens: 100,
  outputTokens: 10,
});

/**
 * Tickets as drawn from `people`: a step each told, and the whole team's
 * count, 30 to 50 a week, at 12 minutes each, as each of them gave it.
 */
const ticketsFrom = (people: readonly string[]): ProviderReply =>
  drawingReply({
    steps: [{ text: "Open the ticket.", by: people }],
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

/** The Brain's results as these tests read them (brain-search.ts `forModel`). */
const packSchema = z.object({
  oldNote: z.string().optional(),
  evidence: z.array(
    z.object({ source: z.string(), old: z.boolean().optional() })
  ),
  memories: z.array(
    z.object({ source: z.string().nullable(), old: z.boolean().optional() })
  ),
});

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
        await ask(question);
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
      await agreedLongAgo();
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
      await mapped(ids, {
        map: drawingReply({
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
        }),
      });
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
        const heard = await store.heardOf(
          own.map(({ source }) => ({ producer: "claim" as const, id: source }))
        );
        return {
          claims: own.length,
          weeks: [...new Set(heard.values())].flatMap((week) =>
            week === null ? [] : [week]
          ),
          drawings: drawings.filter(({ team }) => team === ids.team).length,
        };
      };
      const fresh = await claimed();
      const agreed = await agreedLongAgo();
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

    it("hands nothing over, and marks nothing, when what is old answers after the recall's time", async () => {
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
      // (private-reads.ts).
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
      // What is old answers only once the turn went on without it.
      await withEnv(
        chats,
        {
          ONBOARDING: objectAnswering(
            env.ONBOARDING,
            "heardOf",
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
        asked: 1,
        failed: true,
        told: true,
        private: false,
      });
    });
  }
);
