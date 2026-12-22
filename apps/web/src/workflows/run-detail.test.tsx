import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { RunResultView, StartedWithout } from "./run-detail.tsx";

// What an opened run says of its result: what it returned, or why it
// failed, as core gave them (its panel's section names which); for a
// reader core keeps them from, that only the person it ran for and the
// admins see them; nothing while it runs.

/** A run that completed, changed by `change`. */
const run = (
  change: Partial<WorkflowResourceRun> = {}
): WorkflowResourceRun => ({
  id: "run-1",
  workflowId: "workflow-1",
  version: 2,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "completed",
  createdAt: "2026-10-28T09:00:00.000Z",
  endedAt: "2026-10-28T09:01:00.000Z",
  ...change,
});

/** The view's text, as a person reads it: tags gone, spaces collapsed. */
const textOf = (
  shown: WorkflowResourceRun,
  seesResult = true,
  builder = false
): string =>
  renderToStaticMarkup(
    <I18nProvider i18n={i18n}>
      <RunResultView builder={builder} run={shown} seesResult={seesResult} />
    </I18nProvider>
  )
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/gu, " ")
    .trim();

describe("an opened run's result", () => {
  it("shows what it returned field by field in words, what is nested and money included", () => {
    expect(
      textOf(
        run({
          result: {
            replySent: true,
            invoice: {
              lines: ["Desk", "Chair"],
              total: { minorUnits: 12_050, currency: "EUR" },
            },
            note: null,
          },
        })
      )
    ).toBe(
      "Reply sent Yes Invoice Lines Desk Chair Total 120.50 EUR Note Empty"
    );
  });

  it("shows a moment in words, and keeps to the letter a text that only looks like one", () => {
    const texts = {
      thirteenth: "2026-13-01T12:00:00Z",
      thirtieth: "2026-02-30T12:00:00Z",
      hour: "2026-01-01T25:00:00+02:00",
      words: "2026-01-01T12:00 or later, in Zone Z",
    };
    const shown = textOf(
      run({ result: { ...texts, at: "2026-10-28T09:00:00.000Z" } })
    );

    expect(shown).toContain(
      `Thirteenth ${texts.thirteenth} Thirtieth ${texts.thirtieth} Hour ${texts.hour} Words ${texts.words} At `
    );
    expect(shown).toMatch(/At .*2026/u);
    expect(shown).not.toContain("2026-10-28T09");
  });

  it("says why it failed in core's words, its code only to its builders, under Details", () => {
    const failed = run({
      status: "failed",
      error: { code: "workflow.task_failed", message: "The task failed." },
    });
    expect({
      user: textOf(failed),
      builder: textOf(failed, true, true),
    }).toStrictEqual({
      user: "The task failed.",
      builder: "The task failed. Details workflow.task_failed",
    });
  });

  it("tells a reader core keeps the result from who sees it, and says nothing more to one who may", () => {
    expect({
      keptFrom: textOf(run(), false),
      sees: textOf(run(), true),
    }).toStrictEqual({
      keptFrom:
        "Only the person it ran for and the organization's admins see what it returned or why it failed.",
      sees: "",
    });
  });

  it("says nothing of a result while it runs", () => {
    expect(textOf(run({ status: "running", endedAt: null }), false)).toBe("");
  });
});

/** What an opened run says of the kept values it started without. */
const withoutText = (shown: WorkflowResourceRun): string =>
  renderToStaticMarkup(
    <I18nProvider i18n={i18n}>
      <StartedWithout run={shown} />
    </I18nProvider>
  )
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

describe("an opened run's kept values", () => {
  it("says how many it started without, and nothing when it started with all", () => {
    expect({
      one: withoutText(run({ stateWithheld: 1 })),
      two: withoutText(run({ stateWithheld: 2 })),
      none: withoutText(run()),
    }).toStrictEqual({
      one: "This run started without 1 kept value: it came from something that has since been removed.",
      two: "This run started without 2 kept values: they came from something that has since been removed.",
      none: "",
    });
  });
});
