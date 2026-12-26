import { isRecord } from "@grasp-os/shared/json";
import { i18n, setupI18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { messages as dutch } from "../locales/nl/messages.po";
import {
  addPath,
  deleteFirstPath,
  firstPathOf,
  movePath,
} from "./choice-paths.ts";
import { StepEditError, documentOf } from "./draft-document.ts";
import { referencingSteps, requireSameTarget } from "./step-readers.ts";
import {
  at,
  idsAt,
  problems,
  source,
  waitAs,
  workflow,
} from "./workflow-edit-harness.ts";
import { stepIdsWithin, updateStep } from "./workflow-edit.ts";

/** A rule of a choice: its path named `name`, and what its No holds. */
const pathOf = (
  name: string,
  no: unknown[],
  more: Record<string, unknown> = {}
) => ({
  id: name.toLowerCase(),
  ...more,
  type: "if",
  case: name,
  condition: { $expr: `args.kind == "${name}"` },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [waitAs(`${name.toLowerCase()}Wait`)],
  else: no,
});

/** A path as `addPath` makes it. */
const newPath = (id: string, name: string, no: unknown[]) => ({
  id,
  type: "if",
  case: name,
  condition: { $expr: "false" },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: no,
});

/** A workflow of `steps` alone, which may ask what kind it is given. */
const choosing = (...steps: unknown[]) =>
  JSON.stringify({
    $schema: workflow.$schema,
    args: { kind: "object", fields: { kind: { kind: "string" } } },
    returns: { kind: "null" },
    result: null,
    steps,
  });

/** The choice after the first step of `next`: each rule's ID with its path's name, rule and steps, then what Otherwise holds. */
const choiceIn = (next: string) => {
  const rules: unknown[] = [];
  let step = at(next, "steps", 1);
  while (isRecord(step) && step.type === "if") {
    const { else: no, ...rule } = step;
    rules.push(rule);
    step = Array.isArray(no) ? no[0] : undefined;
  }
  return [...rules, step];
};

/** An Ask AI step, which uses the model the workflow declares. */
const asks = (id: string) => ({
  id,
  type: "generate",
  prompt: "Sum it up",
  returns: { kind: "string" },
});

describe(addPath, () => {
  it("adds paths no run takes yet right before Otherwise, each named by its place and with an ID of its own", () => {
    const text = choosing(
      pathOf("Large", [pathOf("Small", [waitAs("other")])], {
        title: "Size",
        if: { $expr: "args.kind != null" },
      }),
      waitAs("after")
    );
    const one = addPath(text, "large", i18n);
    const two = addPath(one.source, "large", i18n);

    expect([one.id, two.id]).toStrictEqual(["path", "path2"]);
    expect(at(two.source, "steps")).toStrictEqual([
      pathOf(
        "Large",
        [
          pathOf("Small", [
            newPath("path", "Path 3", [
              newPath("path2", "Path 4", [waitAs("other")]),
            ]),
          ]),
        ],
        { title: "Size", if: { $expr: "args.kind != null" } }
      ),
      waitAs("after"),
    ]);
    expect(problems(two.source)).toStrictEqual([]);
  });

  it("makes a branch between Yes and No a choice under the name it had, both its ways kept, in the builder's language", () => {
    const { case: _case, ...yesNo } = pathOf("Large", [
      waitAs("one"),
      waitAs("two"),
    ]);
    const { else: _else, ...yesOnly } = yesNo;
    const builder = setupI18n({ locale: "nl", messages: { nl: dutch } });
    const added = addPath(choosing(yesNo), "large", i18n);

    expect(at(added.source, "steps", 0)).toStrictEqual({
      ...yesNo,
      title: "Large",
      case: "Yes",
      else: [newPath("path", "Path 2", [waitAs("one"), waitAs("two")])],
    });
    expect(problems(added.source)).toStrictEqual([]);
    expect(
      at(addPath(choosing(yesOnly), "large", builder).source, "steps", 0)
    ).toMatchObject({ case: "Ja", else: [{ id: "path", else: [] }] });
  });

  it("keeps a rule with a condition of its own, or with steps beside it, in the Otherwise", () => {
    const guarded = pathOf("Small", [], { if: { $expr: "true" } });
    for (const otherwise of [
      [guarded],
      [pathOf("Small", []), waitAs("beside")],
    ]) {
      const added = addPath(
        choosing(pathOf("Large", otherwise)),
        "large",
        i18n
      );
      expect(at(added.source, "steps", 0, "else")).toStrictEqual([
        newPath("path", "Path 2", otherwise),
      ]);
    }
  });

  it("refuses a step that doesn't branch, and one that is gone", () => {
    expect(() => addPath(source, "lookup", i18n)).toThrow(StepEditError);
    expect(() => addPath(source, "gone", i18n)).toThrow(StepEditError);
  });
});

describe(movePath, () => {
  const head = { title: "Size", if: { $expr: "args.kind != null" } };
  const text = choosing(
    waitAs("before"),
    pathOf(
      "Large",
      [pathOf("Medium", [pathOf("Small", [waitAs("other")])])],
      head
    ),
    waitAs("after")
  );
  /** Path `name` on the rule `id`. */
  const on = (id: string, name: string, more = {}) => {
    const { else: _else, ...rule } = pathOf(name, [], more);
    return { ...rule, id };
  };

  it("moves a path with its name, rule and steps, the choice's own ID, title and condition staying first and Otherwise last", () => {
    const moves = [
      [1, 2],
      [0, 2],
      [2, 0],
    ] as const;
    const moved = moves.map(([from, to]) => movePath(text, "large", from, to));

    expect(moved.map(choiceIn)).toStrictEqual([
      [
        on("large", "Large", head),
        on("small", "Small"),
        on("medium", "Medium"),
        waitAs("other"),
      ],
      [
        on("large", "Medium", head),
        on("small", "Small"),
        on("medium", "Large"),
        waitAs("other"),
      ],
      [
        on("large", "Small", head),
        on("small", "Large"),
        on("medium", "Medium"),
        waitAs("other"),
      ],
    ]);
    for (const next of moved) {
      expect(problems(next)).toStrictEqual([]);
      expect(idsAt(next, "steps")).toStrictEqual(["before", "large", "after"]);
    }
  });

  it("gives back the same workflow when a path is moved back", () => {
    const titled = choosing(
      pathOf("Large", [pathOf("Small", [], { title: "Little" })], head)
    );
    const back = movePath(movePath(titled, "large", 0, 1), "large", 1, 0);
    expect(documentOf(back)).toStrictEqual(documentOf(titled));
    expect(movePath(titled, "large", 1, 1)).toBe(titled);
  });

  it("refuses a place the choice doesn't have, a later path's own rule and a branch between Yes and No", () => {
    expect(() => movePath(text, "large", 0, 3)).toThrow(StepEditError);
    expect(() => movePath(text, "large", -1, 0)).toThrow(StepEditError);
    expect(() => movePath(text, "medium", 0, 1)).toThrow(StepEditError);
    expect(() => movePath(source, "check", 0, 0)).toThrow(StepEditError);
  });
});

describe(deleteFirstPath, () => {
  const head = { title: "Size", if: { $expr: "args.kind != null" } };
  const reading = {
    id: "reader",
    type: "value",
    value: { $expr: "largeWait" },
  };
  const text = choosing(
    waitAs("before"),
    pathOf(
      "Large",
      [pathOf("Medium", [pathOf("Small", [waitAs("other")])])],
      head
    ),
    reading
  );
  const first = firstPathOf("large");

  it("puts the next path first under the choice's own ID, title and condition, the later ones and Otherwise as they were", () => {
    const made = deleteFirstPath(text, "large");

    expect(at(made, "steps")).toStrictEqual([
      waitAs("before"),
      {
        ...pathOf("Medium", [pathOf("Small", [waitAs("other")])], head),
        id: "large",
      },
      reading,
    ]);
  });

  it("drops what was declared for that path's steps alone, not what a path that stays uses", () => {
    const bindings = { model: { contract: "grasp/model-step" } };
    const withModel = (inLater: unknown[]) =>
      JSON.stringify({
        ...documentOf(
          choosing({
            ...pathOf("Large", [{ ...pathOf("Small", []), then: inLater }]),
            then: [asks("ask")],
          })
        ),
        bindings,
      });

    expect([
      documentOf(deleteFirstPath(withModel([]), "large")).bindings,
      documentOf(deleteFirstPath(withModel([asks("again")]), "large")).bindings,
    ]).toStrictEqual([undefined, bindings]);
  });

  it("goes with its own steps alone, whose readers alone would break, and only while it is the path that was seen", () => {
    const moved = movePath(text, "large", 0, 1);
    const later = updateStep(text, "/steps/1/else/0", { case: "Middle" });

    expect({
      path: stepIdsWithin(text, first),
      whole: stepIdsWithin(text, "large"),
      readers: referencingSteps(text, first),
      others: referencingSteps(moved, first),
    }).toStrictEqual({
      path: [first, "largeWait"],
      whole: [
        "large",
        "largeWait",
        "medium",
        "mediumWait",
        "small",
        "smallWait",
        "other",
      ],
      readers: ["reader"],
      others: [],
    });
    expect(() => {
      requireSameTarget(text, later, { id: first });
    }).not.toThrow();
    expect(() => {
      requireSameTarget(text, moved, { id: first });
    }).toThrow(StepEditError);
  });

  it("refuses the only path of a choice, a later path's rule and a branch between Yes and No", () => {
    const only = choosing(pathOf("Large", [waitAs("other")]));
    expect(() => deleteFirstPath(only, "large")).toThrow(StepEditError);
    expect(() => deleteFirstPath(text, "medium")).toThrow(StepEditError);
    expect(() => deleteFirstPath(source, "check")).toThrow(StepEditError);
  });
});
