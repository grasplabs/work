import type { BrainUploadReaders } from "@grasp-os/shared/brain-sources";
import {
  documentCheckMaxLength,
  documentSelectionMaxLength,
} from "@grasp-os/shared/document-ai";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { mockIdp } from "./idp.ts";
import { answeringProvider, testModel } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { openRpc, outcome, signedInApi } from "./sign-in.ts";

// Writing help in a document (`session.documentAi`, document-ai.ts), from
// its threat model: only a member signed in reaches it; what it is given
// is bounded before any model is asked; the Brain is read as the person
// alone, never anyone else's own uploads, and never their own store; what
// the model answers is checked: a rewrite is the passage's Markdown alone,
// a suggestion only kept when its quote is exactly in the document, and a
// citation only when it names a fact the recall returned. Core, connect
// and the Brain are real; only the provider is scripted.

const idp = mockIdp();

/** Signing people in and reading files can be slow on CI. */
const slow = { timeout: 60_000 };

/** A word no other test's text holds, without a digit. */
const word = (): string =>
  `w${crypto
    .randomUUID()
    .replaceAll(/[^a-f]/gu, "")
    .slice(0, 10)}`;

/** WebVTT captions saying `text`: a file the extractor reads. */
const captions = (text: string): Uint8Array =>
  new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${text}\n`
  );

const me: BrainUploadReaders = { kind: "me" };
const everyone: BrainUploadReaders = { kind: "everyone" };

/** How a rewrite's and a check's instructions begin: the provider sees no purpose. */
const rewriteOpening = "You are the writing assistant inside a document editor";
const checkOpening = "You check a document a person is writing";

const textOfRequest = (request: SentRequest): string =>
  JSON.stringify(request.body) ?? "";

const isRewrite = (request: SentRequest): boolean =>
  textOfRequest(request).includes(rewriteOpening);
const isCheck = (request: SentRequest): boolean =>
  textOfRequest(request).includes(checkOpening);

const messagesSchema = z.object({
  messages: z.array(
    z.object({
      content: z.union([
        z.string(),
        z.array(z.object({ text: z.string().optional() })),
      ]),
    })
  ),
});

/** What a call gave the model as its one message: its JSON input. */
const inputOf = (request: SentRequest): Record<string, unknown> => {
  const content = messagesSchema.parse(request.body).messages.at(-1)?.content;
  const text =
    typeof content === "string"
      ? content
      : (content ?? []).map((part) => part.text ?? "").join("");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
};

const factsSchema = z.array(z.object({ fact: z.int(), text: z.string() }));

/** The facts a call gave the model, by number: none when it gave none. */
const factsOf = (request: SentRequest) =>
  factsSchema.parse(inputOf(request).facts ?? []);

/** An answer of `text`. */
const reply = (text: string): ProviderReply => ({
  text,
  inputTokens: 50,
  outputTokens: 20,
});

/**
 * A provider that answers a rewrite with `rewrite`, a check with what
 * `check` makes of its request, and anything else the Brain's upkeep asks
 * with nothing found.
 */
const scripted = async ({
  rewrite = "Rewritten.",
  check = () => ({ suggestions: [] }),
}: {
  rewrite?: string;
  check?: (request: SentRequest) => unknown;
} = {}) =>
  await answeringProvider((requests): ProviderReply | undefined => {
    const request = requests.at(-1);
    if (request === undefined) {
      return undefined;
    }
    if (isRewrite(request)) {
      return reply(rewrite);
    }
    if (isCheck(request)) {
      return reply(JSON.stringify(check(request)));
    }
    return reply(
      textOfRequest(request).includes("You check statements")
        ? JSON.stringify({ supported: [] })
        : JSON.stringify({ entities: [], memories: [] })
    );
  });

const rewriteInput = {
  documentTitle: "Quarterly plan",
  beforeContext: "# Quarterly plan\n\n",
  selection: "We will try to maybe grow the revenue a lot this quarter.",
  afterContext: "\n\n## Risks",
};

describe("writing help in a document", () => {
  // First in the file: no test has connected a provider yet.
  it(
    "tells the person AI isn't set up while the company connected no provider",
    slow,
    async () => {
      const { api } = await signedInApi(idp, "user");

      expect({
        rewrite: await outcome(
          api.documentAi.rewrite({ ...rewriteInput, preset: "improve" })
        ),
        check: await outcome(
          api.documentAi.check({
            documentTitle: "Plan",
            markdown: "Teh plan.",
            checkBrain: false,
          })
        ),
      }).toStrictEqual({
        rewrite: "document_ai.not_configured",
        check: "document_ai.not_configured",
      });
    }
  );

  it(
    "answers nobody signed in, and refuses what it can't take before any model is asked",
    slow,
    async () => {
      const provider = await scripted();
      const { api } = await signedInApi(idp, "user");
      const { core: nobody } = await openRpc();

      expect({
        nobody: await outcome(
          nobody
            .authenticate()
            .documentAi.rewrite({ ...rewriteInput, preset: "improve" })
        ),
        noTask: await outcome(api.documentAi.rewrite(rewriteInput)),
        tooLong: await outcome(
          api.documentAi.rewrite({
            ...rewriteInput,
            selection: "a".repeat(documentSelectionMaxLength + 1),
            preset: "improve",
          })
        ),
        noLanguage: await outcome(
          api.documentAi.rewrite({ ...rewriteInput, preset: "translate" })
        ),
        noPassage: await outcome(
          api.documentAi.rewrite({
            ...rewriteInput,
            selection: "  ",
            preset: "shorter",
          })
        ),
        unknownPreset: await outcome(
          api.documentAi.rewrite({
            ...rewriteInput,
            // SAFETY: none; a page someone changed sends what its types refuse.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            preset: "delete_everything" as "improve",
          })
        ),
        checkTooLong: await outcome(
          api.documentAi.check({
            documentTitle: "Plan",
            markdown: "a".repeat(documentCheckMaxLength + 1),
          })
        ),
        checkEmpty: await outcome(
          api.documentAi.check({ documentTitle: "Plan", markdown: "" })
        ),
        asked: provider.requests.filter(
          (request) => isRewrite(request) || isCheck(request)
        ).length,
      }).toStrictEqual({
        nobody: "auth.unauthenticated",
        noTask: "document_ai.invalid_input",
        tooLong: "document_ai.invalid_input",
        noLanguage: "document_ai.invalid_input",
        noPassage: "document_ai.invalid_input",
        unknownPreset: "document_ai.invalid_input",
        checkTooLong: "document_ai.invalid_input",
        checkEmpty: "document_ai.invalid_input",
        asked: 0,
      });
    }
  );

  it(
    "rewrites the passage as its preset and instruction ask, answering its Markdown alone without a fence around it",
    slow,
    async () => {
      const provider = await scripted({
        rewrite:
          "```markdown\nWe aim to grow revenue by **10%** this quarter.\n```",
      });
      const { api } = await signedInApi(idp, "user");

      const answered = await api.documentAi.rewrite({
        ...rewriteInput,
        preset: "tone_direct",
        instruction: "Mention the 10% target.",
      });
      const request = provider.requests.find((each) => isRewrite(each));
      const input = request === undefined ? {} : inputOf(request);

      expect({
        answered,
        asked: {
          task: input.task,
          instruction: input.instruction,
          passage: input.passage,
          before: input.before,
          after: input.after,
          facts: input.facts,
        },
      }).toStrictEqual({
        answered: {
          markdown: "We aim to grow revenue by **10%** this quarter.",
          model: testModel,
        },
        asked: {
          task: "Rewrite the passage in a direct, plain tone: short sentences, active voice, no filler or hedging.",
          instruction: "Mention the 10% target.",
          passage: rewriteInput.selection,
          before: rewriteInput.beforeContext,
          after: rewriteInput.afterContext,
          facts: undefined,
        },
      });
    }
  );

  it(
    "keeps the fence of a passage rewritten as code, and takes off only a Markdown one",
    slow,
    async () => {
      const answers = ["```ts\nconst x = 1;\n```", "```MD\nHello\n```"];
      await answeringProvider((requests) => {
        const rewrites = requests.filter((each) => isRewrite(each));
        const answer = answers[rewrites.length - 1];
        return answer === undefined ? undefined : reply(answer);
      });
      const { api } = await signedInApi(idp, "user");

      const code = await api.documentAi.rewrite({
        ...rewriteInput,
        preset: "improve",
      });
      const markdown = await api.documentAi.rewrite({
        ...rewriteInput,
        preset: "improve",
      });

      expect({
        code: code.markdown,
        markdown: markdown.markdown,
      }).toStrictEqual({ code: "```ts\nconst x = 1;\n```", markdown: "Hello" });
    }
  );

  it(
    "translates into the language asked, continues from the passage, and drafts where no passage is chosen",
    slow,
    async () => {
      const provider = await scripted({ rewrite: "Wij willen groeien." });
      const { api } = await signedInApi(idp, "user");

      const translated = await api.documentAi.rewrite({
        ...rewriteInput,
        preset: "translate",
        targetLanguage: "Dutch",
      });
      await api.documentAi.rewrite({
        ...rewriteInput,
        selection: "",
        preset: "continue",
      });
      await api.documentAi.rewrite({
        ...rewriteInput,
        selection: "",
        instruction: "Write a 3-bullet summary of our SLA.",
      });
      const tasks = provider.requests
        .filter((each) => isRewrite(each))
        .map((each) => String(inputOf(each).task));

      expect({
        translated: translated.markdown,
        translates: tasks[0]?.startsWith("Translate the passage into Dutch"),
        continues: tasks[1]?.startsWith("Continue the document"),
        drafts: tasks[2]?.startsWith("Write new text"),
      }).toStrictEqual({
        translated: "Wij willen groeien.",
        translates: true,
        continues: true,
        drafts: true,
      });
    }
  );

  it(
    "keeps only suggestions whose quote is exactly in the document and that change it, in the order they appear",
    slow,
    async () => {
      const markdown =
        "# Launch plan\n\nWe launch on Monday. Teh team is ready.\n\nThe launch is on Tuesday, as agreed.";
      await scripted({
        check: () => ({
          suggestions: [
            {
              category: "consistency",
              quote: "on Tuesday",
              replacement: "on Monday",
              reason: "The plan says Monday above.",
            },
            {
              category: "spelling_grammar",
              quote: "Teh team",
              replacement: "The team",
              reason: "A typo.",
            },
            {
              category: "clarity_tone",
              quote: "We will launch shortly",
              replacement: "We launch soon",
              reason: "Not in the document.",
            },
            {
              category: "clarity_tone",
              quote: "as agreed",
              replacement: "as agreed",
              reason: "Changes nothing.",
            },
            {
              category: "spelling_grammar",
              quote: "Teh team",
              replacement: "The team",
              reason: "The same again.",
            },
            {
              category: "brain_fact",
              quote: "We launch on Monday.",
              replacement: "We launch on Friday.",
              reason: "Rests on no fact given.",
              fact: 7,
            },
          ],
        }),
      });
      const { api } = await signedInApi(idp, "user");

      const checked = await api.documentAi.check({
        documentTitle: "Launch plan",
        markdown,
        checkBrain: false,
      });

      expect(checked).toStrictEqual({
        suggestions: [
          {
            id: "suggestion-1",
            category: "spelling_grammar",
            quote: "Teh team",
            replacement: "The team",
            reason: "A typo.",
          },
          {
            id: "suggestion-2",
            category: "consistency",
            quote: "on Tuesday",
            replacement: "on Monday",
            reason: "The plan says Monday above.",
          },
        ],
        checkedBrain: false,
        model: testModel,
      });
    }
  );

  it(
    "holds a claim to what the company's Brain says, citing it, and reads the Brain as the person alone: never another's own upload, nor their own",
    slow,
    async () => {
      const [writer, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const topic = word();
      const companyFact = `The ${topic} office opens at nine every weekday.`;
      const othersSecret = `${word()} The ${topic} office secretly closes at noon.`;
      const writersOwn = `${word()} My own ${topic} office note.`;
      const company = await other.api.brainSources.upload(
        { name: `Office ${topic}.vtt`, bytes: captions(companyFact) },
        everyone,
        crypto.randomUUID()
      );
      await other.api.brainSources.upload(
        { name: `Private ${topic}.vtt`, bytes: captions(othersSecret) },
        me,
        crypto.randomUUID()
      );
      await writer.api.brainSources.upload(
        { name: `Mine ${topic}.vtt`, bytes: captions(writersOwn) },
        me,
        crypto.randomUUID()
      );
      const markdown = `# The ${topic} office\n\nThe ${topic} office opens at ten every weekday.`;
      const provider = await scripted({
        check: (request) => {
          const fact = factsOf(request).find(({ text }) =>
            text.includes("opens at nine")
          )?.fact;
          return {
            suggestions: [
              {
                category: "brain_fact",
                quote: "opens at ten",
                replacement: "opens at nine",
                reason: "The Brain says nine.",
                fact: fact ?? null,
              },
            ],
          };
        },
      });

      const checked = await writer.api.documentAi.check({
        documentTitle: `The ${topic} office`,
        markdown,
      });
      const request = provider.requests.find((each) => isCheck(each));
      const given = request === undefined ? "" : textOfRequest(request);
      const [cited] = checked.suggestions;

      expect({
        checked: {
          ...checked,
          suggestions: checked.suggestions.map(({ citation, ...rest }) => ({
            ...rest,
            citation: citation?.source,
          })),
        },
        titled: (cited?.citation?.title ?? "") !== "",
        givenCompany: given.includes("opens at nine"),
        givenOthers: given.includes(othersSecret.split(" ")[0] ?? "-"),
        givenOwn: given.includes(writersOwn.split(" ")[0] ?? "-"),
      }).toStrictEqual({
        checked: {
          suggestions: [
            {
              id: "suggestion-1",
              category: "brain_fact",
              quote: "opens at ten",
              replacement: "opens at nine",
              reason: "The Brain says nine.",
              citation: { producer: "upload", id: company.source.id },
            },
          ],
          checkedBrain: true,
          model: testModel,
        },
        titled: true,
        givenCompany: true,
        givenOthers: false,
        givenOwn: false,
      });
    }
  );

  it(
    "gives a rewrite what the Brain recalls only when asked, and goes on without it when it holds nothing",
    slow,
    async () => {
      const other = await signedInApi(idp, "user");
      const writer = await signedInApi(idp, "user");
      const topic = word();
      await other.api.brainSources.upload(
        {
          name: `Pricing ${topic}.vtt`,
          bytes: captions(`The ${topic} plan costs forty euros a month.`),
        },
        everyone,
        crypto.randomUUID()
      );
      const provider = await scripted({ rewrite: "Better." });
      const passage = {
        ...rewriteInput,
        selection: `The ${topic} plan price.`,
      };

      await writer.api.documentAi.rewrite({ ...passage, preset: "longer" });
      await writer.api.documentAi.rewrite({
        ...passage,
        preset: "longer",
        includeBrainContext: true,
      });
      const nothing = await writer.api.documentAi.rewrite({
        ...rewriteInput,
        selection: `Nothing ${word()} holds.`,
        preset: "longer",
        includeBrainContext: true,
      });
      // The third's facts aren't looked at: recall adds the nearest
      // passages by meaning, whatever they hold.
      const given = provider.requests
        .filter((each) => isRewrite(each))
        .slice(0, 2)
        .map((each) =>
          factsOf(each).some(({ text }) => text.includes("forty euros"))
        );

      expect({ given, nothing: nothing.markdown }).toStrictEqual({
        given: [false, true],
        nothing: "Better.",
      });
    }
  );
});
