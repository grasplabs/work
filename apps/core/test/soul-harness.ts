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
import { appConnection } from "./mail-connection.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { openRpc, signedInApi } from "./sign-in.ts";
import { standing } from "./soul-rules.ts";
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
    evidence: data.evidence,
    steers: steers.join("\n"),
    read: [...steers, ...modelStrings(data), ...modelStrings(body)].join("\n"),
  };
};

/** Writes the reply to a mail, from what it is sent. */
export type SoulWriter = (request: SentRequest) => ProviderReply;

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
  const key = await createSoul(owner.api);
  const writing: { by?: SoulWriter } = {};
  const { requests } = await answeringProvider((sent) => {
    const request = sent.at(-1);
    return (
      request && (isLook(request.body) ? teachesNothing : writing.by?.(request))
    );
  });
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
 * stay out of the shared one and a retry starts at version 1.
 */
export const soulDeskOf = (
  idp: Idp
): ((options?: { ownSoul?: boolean }) => Promise<SoulDesk>) => {
  let soul: ReturnType<typeof setUpSoul> | undefined;
  return async (options) => {
    soul ??= setUpSoul(idp);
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
      return { draft, card: await reviewed(api.teammates, draft) };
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
