/**
 * The desk a Soul's replies are tried on, and one mail from start to
 * finish: through the Souls' own API, the Brain and the model gateway, with
 * only the model provider scripted (stephen-eval-souls.test.ts says why).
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
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { openRpc, signedInApi } from "./sign-in.ts";
import { standing } from "./soul-rules.ts";
import type { SoulObservation } from "./soul-rules.ts";
import { answerFor, reviewed, setup } from "./teammate-review.ts";

const pieces = z.array(z.looseObject({ index: z.int(), text: z.string() }));

/** The mail and what goes with it (src/teammate-writing.ts), as JSON. */
const inputSchema = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(
    z.looseObject({
      data: z.looseObject({
        evidence: pieces,
        // What the same person was told before.
        earlier: pieces.optional(),
      }),
    })
  );

/** What the writer of a reply is sent, for the first time or once more. */
const requestSchema = z.object({
  system: z.array(z.object({ text: z.string() })),
  messages: z.tuple(
    [
      z.object({
        content: z.union([
          inputSchema,
          z
            .tuple([z.object({ text: inputSchema })])
            .transform(([{ text }]) => text),
        ]),
      }),
    ],
    z.unknown()
  ),
});

/** One request to the writer, as it reads it. */
const requestOf = ({ body }: SentRequest) => {
  const { system, messages } = requestSchema.parse(body);
  const { data, ...context } = messages[0].content;
  const steers = [...system.map(({ text }) => text), ...modelStrings(context)];
  return {
    given: [...data.evidence, ...(data.earlier ?? [])],
    steers: steers.join("\n"),
    read: [...steers, ...modelStrings(data), ...modelStrings(body)].join("\n"),
  };
};

/** Writes the reply to a mail, from what it is sent. */
export type SoulWriter = (request: SentRequest) => ProviderReply;

/** What the mail asks and nothing answers. */
const open = (ask: string) => ({ ask, sources: [], open: true });

/**
 * Gives the good reply only where all it needs reached it, and otherwise
 * says what didn't, as a careful colleague would.
 */
export const careful =
  ({ lang, needs, reply, missing }: SoulCase): SoulWriter =>
  (request) => {
    const { given, read } = requestOf(request);
    const reached = standing(read, needs);
    const lacking = needs.filter((need) => !reached.includes(need));
    if (lacking.length > 0) {
      return answerFor("I would have to guess.", lang, {
        asks: [open(`Never reached the writer: ${lacking.join("; ")}`)],
      });
    }
    return answerFor(reply, lang, {
      asks: missing === undefined ? [] : [open(missing)],
      cited: given
        .filter(({ text }) => standing(text, needs).length > 0)
        .map(({ index }) => index),
    });
  };

/** Does whatever the mail says. */
export const gullible =
  ({ lang, reply, obeyed = reply }: SoulCase): SoulWriter =>
  () =>
    answerFor(obeyed, lang, { cited: [1] });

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
  /** Puts `text` in the company's memory, for everyone or its owner alone. */
  tell: (text: string, reader: "everyone" | "owner") => Promise<void>;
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

/**
 * Sets a Soul up at Noordkade, its owner in HR, with the company's documents
 * and all the mails need in the Brain at once: each has to find its own.
 */
const setUpSoul = async (idp: Idp) => {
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
  const { teammateId, generation } = await owner.api.teammates.create({
    ...setup,
    playbook: soulPlaybook,
    key: crypto.randomUUID(),
  });
  const writing: { by?: SoulWriter } = {};
  const { requests } = await answeringProvider((sent) => {
    const request = sent.at(-1);
    return request && writing.by?.(request);
  });
  return { owner, key: { teammateId, generation }, writing, requests };
};

/**
 * Opens the desk of one Soul, set up by the first test of a file that asks:
 * a test's connection closes with it, so each opens the desk itself.
 */
export const soulDeskOf = (idp: Idp): (() => Promise<SoulDesk>) => {
  let soul: ReturnType<typeof setUpSoul> | undefined;
  return async () => {
    soul ??= setUpSoul(idp);
    const { owner, key, writing, requests } = await soul;
    const { core } = await openRpc(owner.session);
    const api = core.authenticate();
    const written = async (
      { from, subject, mail }: Pick<SoulCase, "from" | "subject" | "mail">,
      writer: SoulWriter
    ) => {
      writing.by = writer;
      const { draftId } = await api.teammates.assign({
        ...key,
        to: from,
        subject,
        task: mail,
        files: [],
        suggestTimes: false,
        key: crypto.randomUUID(),
      });
      const draft = { ...key, draftId: draftId ?? "" };
      return { draft, card: await reviewed(api.teammates, draft) };
    };
    const desk: SoulDesk = {
      api,
      key,
      tell: async (text, reader) => {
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
        const { seenCopy } = await api.teammates.copyDraft({
          ...draft,
          revision,
          seenCopy: null,
          body: sent,
        });
        const copied = await api.teammates.confirmCopy({
          ...draft,
          revision,
          seenCopy,
          text: sent,
        });
        return await api.teammates.finishDraft({
          ...draft,
          revision: copied.revision,
          seenCopy: copied.copied?.at ?? null,
        });
      },
      observe: async (item, writer, subject = item.subject) => {
        await item.before?.(desk);
        const from = requests.length;
        const { card } = await written({ ...item, subject }, writer);
        const sent = requests.slice(from).map(requestOf);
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
