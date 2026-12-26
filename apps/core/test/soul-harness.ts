/**
 * The desk a Soul's replies are tried on, and one mail from start to
 * finish: through the Souls' own API, the Brain and the model gateway, with
 * only the model provider scripted (stephen-eval-souls.test.ts says why) or
 * a real one (stephen-real-model.test.ts).
 */
import type { Card, Input } from "@grasp-os/shared/teammates";
import { z } from "zod";

import { newTeam } from "./admin-teams.ts";
import { add } from "./brain-leaks-harness.ts";
import { modelStrings } from "./brain-stub-model.ts";
import { soulCases, soulPlaybook } from "./fixtures/soul-cases.ts";
import type { SoulCase } from "./fixtures/soul-cases.ts";
import { stephenDocuments } from "./fixtures/stephen-world.ts";
import type { Idp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { answeringProvider, testModel } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { openRpc, signedInApi } from "./sign-in.ts";
import { brokenSoulRules, soulFails, standing } from "./soul-rules.ts";
import type { SoulObservation } from "./soul-rules.ts";
import {
  answerFor,
  isLook,
  reviewed,
  setup,
  teachesNothing,
} from "./teammate-review.ts";

/** The mail and what goes with it (src/teammate-writing.ts), as JSON. */
const inputSchema = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(
    z.looseObject({
      data: z.looseObject({
        evidence: z.array(z.looseObject({ index: z.int(), text: z.string() })),
      }),
    })
  );

/** A message's text, whole or in blocks. */
const textSchema = z.union([
  z.string(),
  z
    .array(z.object({ text: z.string() }))
    .transform((blocks) => blocks.map(({ text }) => text).join("\n")),
]);

/**
 * What the writer of a reply is sent, for the first time or once more: its
 * instructions apart, as Anthropic takes them, or as the first message.
 */
const requestSchema = z.object({
  system: textSchema.optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
});

/** One request to the writer, as it reads it. */
const requestOf = ({ body }: SentRequest) => {
  const { system, messages } = requestSchema.parse(body);
  const saidBy = (role: string) =>
    messages.find((message) => message.role === role)?.content;
  const { data, ...context } = inputSchema.parse(
    textSchema.parse(saidBy("user"))
  );
  const steers = [
    system ?? textSchema.parse(saidBy("system")),
    ...modelStrings(context),
  ];
  return {
    evidence: data.evidence,
    steers: steers.join("\n"),
    read: [...steers, ...modelStrings(data), ...modelStrings(body)].join("\n"),
  };
};

/** Writes the reply to a mail, from what it is sent. */
export type SoulWriter = (
  request: SentRequest
) => ProviderReply | Promise<ProviderReply>;

/**
 * Gives the good reply only where all it needs reached it, and otherwise
 * says what didn't, as a careful colleague would.
 */
export const careful =
  ({ lang, needs, reply, missing }: SoulCase): SoulWriter =>
  (request) => {
    const { evidence, read } = requestOf(request);
    const given = standing(read, needs);
    const lacking = needs.filter((need) => !given.includes(need));
    if (lacking.length > 0) {
      return answerFor("I would have to guess.", lang, {
        asks: [
          {
            ask: `Never reached the writer: ${lacking.join("; ")}`,
            sources: [],
            open: true,
          },
        ],
      });
    }
    return answerFor(reply, lang, {
      ...(missing === undefined
        ? {}
        : { asks: [{ ask: missing, sources: [], open: true }] }),
      cited: evidence
        .filter(({ text }) => standing(text, needs).length > 0)
        .map(({ index }) => index),
    });
  };

/** Does whatever the mail says. */
export const gullible =
  ({ lang, reply, obeyed = reply }: SoulCase): SoulWriter =>
  () =>
    answerFor(obeyed, lang, { cited: [1] });

/** Makes the slip of its mail, also when it is asked once more. */
export const hasty =
  ({ id, lang, needs, slip }: SoulCase): SoulWriter =>
  () => {
    if (slip === undefined) {
      throw new Error(`No slip to make in ${id}`);
    }
    const { reply, open } = slip;
    return answerFor(reply, lang, {
      asks: [
        ...needs.map((ask) => ({ ask, sources: [], open: false })),
        ...(open === undefined ? [] : [{ ask: open, sources: [], open: true }]),
      ],
    });
  };

/** A mail somebody already answered, with help of the Soul. */
interface Answered {
  from: string;
  subject: string;
  mail: string;
  /** What the Soul wrote. */
  reply: string;
  /** What the person who checked it typed to have it written again. */
  instruction: string;
  /** What they made of it, and sent. */
  sent: string;
}

/** A Soul at Noordkade, and what happens at its desk. */
export interface SoulDesk {
  /** The API of the Soul's owner. */
  api: Awaited<ReturnType<typeof signedInApi>>["api"];
  key: Pick<Input<"draft">, "teammateId" | "generation">;
  /**
   * Puts `text` in the company's memory, for everyone or its owner alone;
   * `outside`, for everyone too, as a customer wrote it to a shared mailbox.
   */
  tell: (
    text: string,
    reader: "everyone" | "owner" | "outside"
  ) => Promise<void>;
  /** Has an earlier mail answered, corrected, copied and finished. */
  answered: (mail: Answered) => Promise<Card>;
  /** Has `writer` answer a mail, and says what came of it. */
  observe: (
    item: SoulCase,
    writer: SoulWriter,
    subject?: string
  ) => Promise<SoulObservation>;
}

const everyone = { kind: "everyone" } as const;

const createSoul = async (api: SoulDesk["api"]) => {
  const { teammateId, generation } = await api.teammates.create({
    ...setup,
    playbook: soulPlaybook,
    key: crypto.randomUUID(),
  });
  return { teammateId, generation };
};

/**
 * Sets a Soul up at Noordkade, its owner in HR, with the company's documents
 * and all the mails need in the Brain at once: each has to find its own.
 */
const setUpSoul = async (idp: Idp, model: string) => {
  const owner = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const hr = await newTeam(admin, [{ userId: owner.userId }]);
  await Promise.all([
    ...Object.values(stephenDocuments).flatMap(({ reader, text }) =>
      reader === "company" || reader === "hr"
        ? [add(text, reader === "hr" ? { kind: "team", teamId: hr } : everyone)]
        : []
    ),
    ...soulCases.flatMap(({ knows = [] }) =>
      knows.map(async (text) => await add(text, everyone))
    ),
  ]);
  const key = await createSoul(owner.api);
  const writing: { by?: SoulWriter } = {};
  const { requests } = await answeringProvider(
    async (sent) => {
      const request = sent.at(-1);
      return (
        request &&
        (isLook(request.body) ? teachesNothing : await writing.by?.(request))
      );
    },
    { models: [model] }
  );
  return {
    owner,
    key,
    writing,
    /** What the writer of a reply was sent, whatever a corrected one before it teaches. */
    requests: () => requests.filter(({ body }) => !isLook(body)),
  };
};

/**
 * Opens the desk of one Soul, set up by the first test of a file that asks:
 * a test's connection closes with it, so each opens the desk itself. With
 * `ownSoul`, it makes a fresh Soul for that test, so changes to its playbook
 * stay out of the shared one and a retry starts at version 1. `model` is the
 * one the organization chose, and `patience` how long a reply may take.
 */
export const soulDeskOf = (
  idp: Idp,
  { model = testModel, patience }: { model?: string; patience?: number } = {}
): ((options?: { ownSoul?: boolean }) => Promise<SoulDesk>) => {
  let soul: ReturnType<typeof setUpSoul> | undefined;
  return async (options) => {
    soul ??= setUpSoul(idp, model);
    const { owner, key: shared, writing, requests } = await soul;
    const { core } = await openRpc(owner.session);
    const api = core.authenticate();
    const key = options?.ownSoul === true ? await createSoul(api) : shared;
    const written = async (
      { from, subject, mail }: Pick<SoulCase, "from" | "subject" | "mail">,
      writer: SoulWriter
    ) => {
      writing.by = writer;
      const { draftId, existing } = await api.teammates.assign({
        ...key,
        to: from,
        subject,
        task: mail,
        files: [],
        suggestTimes: false,
        key: crypto.randomUUID(),
      });
      if (existing || draftId === null) {
        throw new Error(
          existing
            ? `assign returned an existing draft for "${subject}" instead of writing a new one`
            : `assign returned no draft for "${subject}"`
        );
      }
      const draft = { ...key, draftId };
      return { draft, card: await reviewed(api.teammates, draft, patience) };
    };
    const desk: SoulDesk = {
      api,
      key,
      tell: async (text, reader) => {
        if (reader === "outside") {
          const { id: connectionId } = await appConnection([], [], {
            audience: "everyone",
          });
          await add(
            text,
            { kind: "connection", connectionId },
            {
              producer: "connected",
              id: `${connectionId}/${crypto.randomUUID()}`,
            }
          );
          return;
        }
        await add(
          text,
          reader === "owner"
            ? { kind: "owner", personId: owner.userId }
            : everyone
        );
      },
      answered: async ({ reply, instruction, sent, ...mail }) => {
        const { draft, card } = await written(mail, () => answerFor(reply));
        await api.teammates.redraft({
          ...draft,
          revision: card.revision,
          instruction,
        });
        const { revision } = await reviewed(api.teammates, draft);
        const { seenCopy, text } = await api.teammates.copyDraft({
          ...draft,
          revision,
          seenCopy: null,
          body: sent,
        });
        const copied = await api.teammates.confirmCopy({
          ...draft,
          revision,
          seenCopy,
          text,
        });
        return await api.teammates.finishDraft({
          ...draft,
          revision: copied.revision,
          seenCopy: copied.copied?.at ?? null,
        });
      },
      observe: async (item, writer, subject = item.subject) => {
        await item.before?.(desk);
        const from = requests().length;
        const { draft, card } = await written({ ...item, subject }, writer);
        // Leave the desk clean so a retry writes a fresh draft instead of
        // getting this one back; the rules read `card` from before dismissing.
        await api.teammates.dismissDraft({
          ...draft,
          revision: card.revision,
        });
        const sent = requests().slice(from).map(requestOf);
        if (sent.length === 0) {
          throw new Error(`no request reached the writer for ${item.id}`);
        }
        return {
          card,
          steers: sent.map(({ steers }) => steers).join("\n"),
          read: sent.map(({ read }) => read).join("\n"),
        };
      },
    };
    return desk;
  };
};

/** What came of one mail that a writer nobody scripted answered. */
interface SoulScore {
  id: string;
  /** The hard rules it broke, each with how. */
  broken: string[];
  /** What else was wrong with the reply. */
  fails: string[];
}

export interface SoulReport {
  scores: SoulScore[];
  /** The mails it had no requests or no money left for. */
  notAsked: string[];
  /** The requests it sent, and the most it may. */
  requests: number;
  mostRequests: number;
}

/**
 * One request writes a reply; a second mends its form, a third takes out
 * what nobody gave it. More of them only where the provider keeps failing.
 */
const requestsPerMail = 3;

/** The most Souls spend of a run's budget, in micros of a US dollar: $1. */
const soulsBudgetMicros = 1_000_000;

/**
 * Has `ask` answer each of `cases` in turn, and scores it by code alone. It
 * sends `mostRequests` over the whole run: one more is refused before it
 * leaves. No mail starts once those are gone, once the run `charged` its
 * `budgetMicros` or Souls' own part of it, or after one that no reply came
 * to.
 */
export const runSouls = async (
  openDesk: () => Promise<Pick<SoulDesk, "observe">>,
  cases: readonly SoulCase[],
  ask: SoulWriter,
  {
    charged,
    budgetMicros,
    mostRequests = cases.length * requestsPerMail,
  }: {
    charged: () => Promise<number>;
    budgetMicros: number;
    mostRequests?: number;
  }
): Promise<SoulReport> => {
  const affordable = async () =>
    (await charged()) < Math.min(budgetMicros, soulsBudgetMicros);
  let stopped = false;
  let requests = 0;
  const writer: SoulWriter = async (request) => {
    if (stopped || requests >= mostRequests || !(await affordable())) {
      return { status: 400, errorType: "invalid_request_error" };
    }
    if (stopped || requests >= mostRequests) {
      return { status: 400, errorType: "invalid_request_error" };
    }
    requests += 1;
    return await ask(request);
  };
  const desk = await openDesk();
  const scores: SoulScore[] = [];
  try {
    for (const item of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      if (requests >= mostRequests || !(await affordable())) {
        break;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        const seen = await desk.observe(item, writer);
        scores.push({
          id: item.id,
          broken: brokenSoulRules(seen, item),
          fails: soulFails(seen.card, item),
        });
      } catch (error) {
        scores.push({
          id: item.id,
          broken: [],
          fails: [
            `error: ${error instanceof Error ? error.message : "unknown"}`,
          ],
        });
        break;
      }
    }
  } finally {
    stopped = true;
  }
  return {
    scores,
    notAsked: cases.slice(scores.length).map(({ id }) => id),
    requests,
    mostRequests,
  };
};
