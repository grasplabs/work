import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { topSteps } from "./draft-document.ts";
import { insertAction } from "./insert-action.ts";
import { askSoul, withAttachedFiles } from "./step-bindings.ts";
import { at, problems, workflow } from "./workflow-edit-harness.ts";
import { deleteStep, updateStep } from "./workflow-edit.ts";

/** The ID of a Soul, told from others by `n`. */
const tm = (n: string) =>
  teammateIdSchema.parse(`tm_00000000-0000-4000-8000-00000000000${n}`);

describe(askSoul, () => {
  it("asks a Soul by its ID, once declared for two steps, another for one of them, and none once no step does", () => {
    const blank = JSON.stringify({ $schema: workflow.$schema, steps: [] });
    const ada = { teammateId: tm("1"), name: "Ada" };
    const place = { ...topSteps, index: 0 };
    const choice = {
      kind: "teammate",
      teammate: ada,
      called: "Ask a Soul",
    } as const;
    const one = insertAction(blank, place, choice, i18n);
    const two = insertAction(one.source, place, choice, i18n);
    const apart = askSoul(two.source, two.id, {
      teammateId: tm("2"),
      name: "Max",
    });
    const bothMoved = askSoul(apart, one.id, {
      teammateId: tm("2"),
      name: "Max",
    });

    expect({
      problems: problems(one.source),
      step: at(one.source, "steps", 0),
      two: at(two.source, "bindings"),
      apart: at(apart, "bindings"),
      bothMoved: at(bothMoved, "bindings"),
      gone: at(deleteStep(one.source, one.pointer), "bindings"),
    }).toStrictEqual({
      problems: [],
      step: {
        id: "draft",
        type: "call",
        title: "Ask a Soul",
        teammate: "ada",
        action: "draft",
        args: {},
      },
      two: { teammates: { ada: { teammate: tm("1") } } },
      apart: {
        teammates: {
          ada: { teammate: tm("1") },
          max: { teammate: tm("2") },
        },
      },
      bothMoved: { teammates: { max: { teammate: tm("2") } } },
      gone: undefined,
    });
  });
});

describe(withAttachedFiles, () => {
  it("gives a call the run's files once it attaches one, and none once it attaches none", () => {
    const start = insertAction(
      JSON.stringify({ $schema: workflow.$schema, steps: [] }),
      { ...topSteps, index: 0 },
      {
        kind: "action",
        contract: "action/mail/abc",
        title: "Mail",
        action: "send",
        called: "Send",
        answersFile: false,
      },
      i18n
    );
    const given = (text: string, args: unknown) =>
      withAttachedFiles(updateStep(text, "/steps/0", { args }), start.id);
    const attached = given(start.source, {
      attachments: [{ file: { $expr: "args.invoice.id" } }],
    });

    expect({
      from: at(attached, "steps", 0, "from"),
      files: at(attached, "bindings", "files"),
      taken: given(attached, {}),
      // Another app's own attachments are no files of the run.
      other: at(
        given(start.source, { attachments: [{ url: "https://a.test" }] }),
        "steps",
        0,
        "from"
      ),
    }).toStrictEqual({
      from: "runFiles",
      files: { runFiles: { contract: "grasp/files" } },
      taken: start.source,
      other: undefined,
    });
  });
});
