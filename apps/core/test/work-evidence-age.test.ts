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
  personalChatsOf,
  readResult,
  says,
  toolResults,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import { handOverNow } from "./brain-next-interviews-harness.ts";
import { mockIdp } from "./idp.ts";
import {
  answering,
  eachAloneInTheStore,
  interviewOf,
} from "./interview-link.ts";
import type { Answer, ProviderReply } from "./model-provider.ts";
import {
  agree,
  fact,
  intake,
  mapped,
  openLink,
  sevenTeam,
  sevenTold,
} from "./onboarding-team.ts";
import type { Ids } from "./onboarding-team.ts";
import { signedInApi } from "./sign-in.ts";

// How old what a piece of work rests on is (packages/shared/src/
// work-knowledge.ts, the onboarding store's `#heardWeeks`), through the
// onboarding as it draws the work and gives it to the Brain, its Knowledge
// tab, and what a chat's model is told of its hours in a real turn
// (`show_thinking`), and of the team's claims, drawings and routines it is
// handed from the Brain (brain-search.ts `oldSourcesOf`), by the recall
// before a question and by its own search. The model provider is faked behind connect. Connect
// checks a model call's grant against its own clock, which a faked `Date`
// in the tests' isolate never reaches: so the interviews are made old
// instead, every time the store keeps of their agreements moved back
// alike (`agreedLongAgo`), and everything else runs now. The ways it can
// fail, tried here:
//
// - Drawing the work again from the same interviews making it look new:
//   its Knowledge tab and the model's warning go by when it was drawn.
// - New evidence not counting: someone who tells it again leaves it old.
// - Withdrawn evidence still counting: the newest agreement stays after
//   the person who made it withdrew.
// - A day, or a week, told to the model.
// - Someone's newer agreement marking new what doesn't rest on them.
// - Anything but a team's claim, drawing or routine marked old.

const idp = mockIdp();

const dayMs = 86_400_000;

/** How far the interviews are moved back: every day of their week is then more than 180 days ago. */
const longAgoMs = 200 * dayMs;

/** `at` (ISO 8601), `longAgoMs` earlier. */
const back = (at: string): string =>
  new Date(Date.parse(at) - longAgoMs).toISOString();

/** Whose agreements a piece of work was drawn from, as the store keeps them. */
const agreedSchema = z.record(z.string(), z.string());

/**
 * Moves every agreement the store keeps back by `longAgoMs`, alike
 * everywhere it keeps one: when each person last agreed, the generation
 * drawn of them, and whose agreements each piece of work was drawn from.
 * Nothing else changes, so nothing is due that wasn't. When each agreed
 * then is returned, by person.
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

    it("goes by the newest agreement it still rests on: never by drawing it again, newer once someone tells it again, and old again once they withdraw", async () => {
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
        await intake(ids);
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
      expect({ longAgo, fresh, old, redrawn }).toStrictEqual({
        // The six agreed within one test, so in one week.
        longAgo: [old.heard],
        fresh: {
          freshness: "recent",
          heard: isoWeekOf(fresh.drawnOn ?? ""),
          drawnOn: fresh.drawnOn,
          hours: line,
          dated: false,
        },
        old: {
          freshness: "old",
          heard: longAgo[0],
          drawnOn: fresh.drawnOn,
          hours: warned,
          dated: false,
        },
        // When it was drawn says so; how old it is stays.
        redrawn: {
          freshness: "old",
          heard: longAgo[0],
          drawnOn: redrawn.drawnOn,
          hours: warned,
          dated: false,
        },
      });

      // Rik tells it again, today.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "step", "Checks the queue again before leaving."),
        ],
        1
      );
      await drawn(tellers);
      const toldAgain = await seen();
      // Rik withdraws: what rests on him goes, and it is drawn without him.
      await interviewOf(await openLink(ids.rik)).withdraw();
      await drawn(tellers.filter((person) => person !== ids.rik));
      const withdrawn = await seen();
      expect({ toldAgain, withdrawn }).toStrictEqual({
        toldAgain: {
          freshness: "recent",
          heard: isoWeekOf(toldAgain.drawnOn ?? ""),
          drawnOn: toldAgain.drawnOn,
          hours: line,
          dated: false,
        },
        withdrawn: {
          freshness: "old",
          heard: longAgo[0],
          drawnOn: withdrawn.drawnOn,
          hours: warned,
          dated: false,
        },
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
        await intake(ids);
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
      // Rik tells the tickets again, today: the drawing rests on him, the
      // Zendesk claim doesn't.
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "step", "Checks the queue again before leaving."),
        ],
        1
      );
      await drawn(tellers);
      const toldAgain = await handed();
      // Rik withdraws: the drawing is drawn without him.
      await interviewOf(await openLink(ids.rik)).withdraw();
      await drawn(tellers.filter((person) => person !== ids.rik));
      const withdrawn = await handed();
      expect({ fresh, old, redrawn, toldAgain, withdrawn }).toStrictEqual({
        fresh: both(false, false),
        old: both(true, true),
        redrawn: both(true, true),
        toldAgain: both(true, false),
        withdrawn: both(true, true),
      });
    });
  }
);
