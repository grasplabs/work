// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { stepSummaries } from "./canvas/step-summaries.ts";
import { documentOf, stepRecordsOf } from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { useStepData } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { valueOfWords, wordsOf } from "./text-with-data.ts";
import { duplicateStep, moveStep } from "./workflow-edit.ts";

// The names a step's data goes by, one for its picker, its rules, the words
// of a text and its card: each tells its step from every other's.

const review = (id: string, title?: string) => ({
  id,
  type: "generate",
  ...(title === undefined ? {} : { title }),
  instructions: "Read it.",
  returns: { kind: "object", fields: { urgent: { kind: "boolean" } } },
});

/** Reads what those before it give. */
const last = { id: "last", type: "if", condition: { $expr: "review2.urgent" } };

/** What step `last` of `source` may read, as its controls show it. */
const shownIn = (source: string): ShownData[] => {
  const shown: ShownData[] = [];
  const Reader = () => {
    shown.push(...useStepData()(source, "last"));
    return null;
  };
  renderToString(
    <I18nProvider i18n={i18n}>
      <Reader />
    </I18nProvider>
  );
  return shown;
};

const namesIn = (steps: readonly unknown[]) =>
  shownIn(JSON.stringify({ steps: [...steps, last] })).map(
    ({ from, expression }) => [from, expression]
  );

/** Each step of `source` and its own title, in order. */
const titles = (source: string) =>
  stepRecordsOf(documentOf(source)).map(({ id, title }) => [id, title]);

describe("the names a step's data goes by", () => {
  beforeAll(async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    await loadExpressionParser();
  });

  it("tells a duplicated step's data from the first's by one name, in a list, among words and on a card", () => {
    const { source } = duplicateStep(
      JSON.stringify({ steps: [review("review", "Review request"), last] }),
      "/steps/0"
    );
    const data = shownIn(source);
    const words =
      "First {Urgent · Review request}, then {Urgent · Review request 2}.";
    const written = valueOfWords(words, data);
    const { summaries } = stepSummaries(source, {
      tasks: ["review", "review2", "last"].map((id, index) => ({
        id,
        pointer: `/steps/${String(index)}`,
        kind: "generate",
        label: null,
        detail: null,
        guarded: false,
        app: null,
        scopes: [],
      })),
    });

    expect({
      list: data.map(({ label, from, expression }) => [
        label,
        from,
        expression,
      ]),
      written,
      read: wordsOf(written, data),
      card: summaries.get("last"),
    }).toStrictEqual({
      list: [
        ["Urgent", "Review request", "review.urgent"],
        ["Urgent", "Review request 2", "review2.urgent"],
      ],
      written: {
        // oxlint-disable-next-line no-template-curly-in-string -- the expression as it is written
        $expr: "`First ${review.urgent}, then ${review2.urgent}.`",
      },
      read: words,
      card: "Review request 2 · Urgent",
    });
  });

  it("gives each copy of a titled step a title of its own, inside it too, that it keeps wherever it is moved, and changes no other's", () => {
    const first = duplicateStep(
      JSON.stringify({
        steps: [
          review("review", "Review request"),
          {
            id: "each",
            type: "forEach",
            title: "Q4 2025",
            items: { $expr: "[1]" },
            do: [review("inner", "Look closer"), review("plain")],
          },
        ],
      }),
      "/steps/0"
    ).source;
    // A copy of the copy, then of the loop with what it holds.
    const second = duplicateStep(first, "/steps/1").source;
    const third = duplicateStep(second, "/steps/3").source;

    expect({
      titles: titles(third),
      moved: titles(moveStep(third, "review3", "review")).slice(0, 3),
    }).toStrictEqual({
      titles: [
        ["review", "Review request"],
        ["review2", "Review request 2"],
        ["review3", "Review request 3"],
        ["each", "Q4 2025"],
        ["inner", "Look closer"],
        ["plain", undefined],
        ["each2", "Q4 2025 2"],
        ["inner2", "Look closer 2"],
        ["plain2", undefined],
      ],
      moved: [
        ["review3", "Review request 3"],
        ["review", "Review request"],
        ["review2", "Review request 2"],
      ],
    });
  });

  it("leaves a name nobody else has as it is, and gives none that another step has already", () => {
    expect({
      own: namesIn([review("review"), review("review2", "Second look")]),
      taken: namesIn([
        review("review", "Review"),
        review("review2", "Review"),
        review("third", "Review 2"),
        // Named by its ID, as the first is by its title.
        review("review_"),
      ]),
    }).toStrictEqual({
      own: [
        ["Review", "review.urgent"],
        ["Second look", "review2.urgent"],
      ],
      taken: [
        ["Review", "review.urgent"],
        ["Review 3", "review2.urgent"],
        ["Review 2", "third.urgent"],
        ["Review 4", "review_.urgent"],
      ],
    });
  });
});
