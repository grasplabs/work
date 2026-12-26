import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalText } from "@grasp-os/shared/json";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { DiagramScope } from "@grasp-os/shared/workflow-diagrams";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { memberOf } from "../src/auth/identity.ts";
import { draftWatch } from "../src/durable-objects.ts";
import { draftOfObject } from "../src/object-drafts.ts";
import { publish } from "../src/publish.ts";
import { readWorkflowVersion } from "../src/versions.ts";
import { compileWorkflow } from "../src/workflow-builds.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { deleteWorkflowResource } from "../src/workflow-deletion.ts";
import {
  editWorkflowDraft,
  editWorkflowStep,
  workflowDraft,
  workflowDrafted,
} from "../src/workflow-editor.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  workflowKind,
  definitionProblems,
  starterDefinition,
  workflowVersions,
} from "../src/workflow-versions.ts";
import { startCandidateRun } from "../src/workflows/candidate-runs.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { person as identityOf } from "./sealed-run-harness.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import {
  alteredVersion,
  checkerDown,
  idleStep,
  olderDefinition,
  publishDefinition,
  storedBefore,
} from "./workflow-publishing.ts";

// A workflow's draft as its editor writes it (workflow-editor.ts, on
// drafts.ts), from its threat model: two edits at once never both land,
// text that doesn't pass is kept but never drawn or published, only
// builders read it, and it goes with its workflow. Each test makes its own
// people and workflows.

const idp = mockIdp();

/** A member of the organization in `role`, as their session has them. */
const person = async (role: Role, staff = false): Promise<Identity> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: [],
    staff,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/**
 * A definition that passes, ending in `status`, with `steps` (one that does
 * nothing by default), as canonical JSON: the text a draft keeps of it.
 */
const definitionOf = ({
  status = "done",
  steps = [idleStep],
}: { status?: string; steps?: unknown[] } = {}): string =>
  canonicalText({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status },
    steps,
  });

/** A definition's text as a diff lays it out, a member a line. */
const laidOut = (text: string) =>
  `${JSON.stringify(JSON.parse(text), null, 2)}\n`;

/** A step that waits a moment, `id`. */
const waitStep = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "wait",
  for: "1 second",
  ...more,
});

/** How many checkpoints of workflow `id`'s draft are stored. */
const storedCheckpoints = async (
  id: string,
  table: "checkpoints" | "blobs" = "checkpoints"
): Promise<number> =>
  await runInDurableObject(draftWatch(env, id), (_object, state) => {
    const [row] = state.storage.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
      .toArray();
    return row?.n ?? 0;
  });

/** Publishes workflow `id`'s draft at `revision`, as its builder `by` does. */
const publishAt = async (by: Identity, id: string, revision: number) =>
  await publish(env, workflowKind, by, id, revision);

const workflowOf = async (by: Identity) =>
  await createWorkflowResource(env, by, `draft-${unique()}`);

/** A branch every run takes the Yes of, with `fields`. */
const branchStep = (id: string, fields: object) => ({
  id,
  type: "if",
  condition: { $expr: "true" },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [waitStep(`${id}Wait`)],
  ...fields,
});

/** Scopes as the drawing reads them, with the scopes their tasks hold. */
const drawn = (
  scopes: readonly DiagramScope[] | undefined
): unknown[] | undefined =>
  scopes?.map(({ kind, name, guarded, tasks }) => ({
    kind,
    name,
    guarded,
    tasks: tasks.map(({ id, scopes: inner }) => ({
      id,
      scopes: drawn(inner),
    })),
  }));

/** A definition whose early end gives `result`, of four details: one may be null, one left out. */
const endingWith = (result: unknown) =>
  canonicalText({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({
      who: { kind: "string" },
      paid: { kind: "boolean" },
      note: { kind: "string", nullable: true },
      tag: { kind: "string", optional: true },
    }),
    result: { who: "all", paid: true, note: null },
    steps: [idleStep, { id: "declined", type: "end", result }],
  });

describe("a workflow's draft", () => {
  it("keeps a published mistyped result for repair but never restores unsafe fields", async () => {
    const ada = await person("builder");
    const { id } = await workflowOf(ada);
    const { version } = await publishDefinition(env, ada, id, definitionOf());
    const replaceResult = async (result: unknown) => {
      const source = canonicalText({ ...JSON.parse(definitionOf()), result });
      await alteredVersion(id, "definition = ?, definition_hash = ?", [
        source,
        await sha256Hex(source),
      ]);
      return source;
    };
    const source = await replaceResult({ status: 1 });
    const draft = await workflowDraft(env, ada, id);
    expect(draft).toMatchObject({
      source,
      problems: [{ code: "workflow.result_type", pointer: "/result" }],
    });
    await expect(outcome(readWorkflowVersion(env, id, version))).resolves.toBe(
      "version.outdated"
    );
    await expect(outcome(publishAt(ada, id, draft.revision))).resolves.toBe(
      "workflow.definition_invalid"
    );
    await replaceResult({ status: 1, ["__proto__"]: null });
    await expect(workflowDraft(env, ada, id)).resolves.toMatchObject({
      source: starterDefinition,
      outdated: "starter",
    });
  });

  it("starts from a definition that passes, published only once it has a step, as the next version", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const started = await workflowDraft(env, ada, workflow.id);
    expect(started).toMatchObject({ revision: 0, problems: [] });

    const saved = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: started.source,
    });
    expect(saved).toMatchObject({ revision: 1, problems: [] });
    // Its start alone: nothing a run of it would do.
    const startOnly = await outcome(publishAt(ada, workflow.id, 1));
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 1,
      source: definitionOf(),
    });
    const first = await publishAt(ada, workflow.id, 2);
    expect({ startOnly, first: first.version }).toStrictEqual({
      startOnly: "workflow.definition_invalid",
      first: 1,
    });
    // Once published, the draft is over that version: a later edit builds
    // on it, and publishes only at the revision it was read at.
    const after = await workflowDraft(env, ada, workflow.id);
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: after.revision,
      source: definitionOf({ status: "later" }),
    });
    await expect(
      outcome(publishAt(ada, workflow.id, after.revision))
    ).resolves.toBe("draft.conflict");
    await publishAt(ada, workflow.id, after.revision + 1);
    await expect(workflowVersions(env, ada, workflow.id)).resolves.toHaveLength(
      2
    );
  });

  it("is the live version's definition once published, changing nothing over it", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const definition = definitionOf();
    await publishDefinition(env, ada, workflow.id, definition);
    const draft = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );
    await expect(workflowDraft(env, ada, workflow.id)).resolves.toMatchObject({
      revision: draft.revision,
      source: definition,
      problems: [],
    });
    expect(draft.changed).toStrictEqual([]);
  });

  it.each([
    { returns: { kind: "string" }, result: 42, pointer: "/result" },
    {
      returns: { kind: "json" },
      result: { "a/b~": [{ ["__proto__"]: null, x: 1 }] },
      pointer: "/result/a~1b~0/0/__proto__",
    },
  ])(
    "keeps an invalid result for repair at $pointer and refuses publication",
    async ({ returns, result, pointer }) => {
      const ada = await person("builder");
      const { id } = await workflowOf(ada);
      const source = canonicalText({
        $schema: workflowSchemaUrl,
        returns,
        result,
        steps: [idleStep],
      });
      const draft = await editWorkflowDraft(env, ada, id, {
        revision: 0,
        source,
      });
      expect(draft.source).toBe(source);
      expect(draft.problems.map((problem) => problem.pointer)).toStrictEqual([
        pointer,
      ]);
      await expect(outcome(publishAt(ada, id, draft.revision))).resolves.toBe(
        "workflow.definition_invalid"
      );
    }
  );

  it("rebuilds the same program from a published JSON result with nested fields and nulls", async () => {
    const ada = await person("builder");
    const { id } = await workflowOf(ada);
    const document = {
      $schema: workflowSchemaUrl,
      returns: { kind: "json" },
      result: { z: [{ y: null, a: 42 }], a: null },
      steps: [idleStep],
    };
    const first = await publishDefinition(
      env,
      ada,
      id,
      JSON.stringify(document)
    );
    const stored = await readWorkflowVersion(env, id, first.version);
    expect(stored.definition).toBe(canonicalText(document));
    expect(stored.checked.document).toStrictEqual(document);
    const rebuilt = await compileWorkflow(env, stored.checked, id);
    expect(rebuilt.build).toStrictEqual(stored.build);
  });

  it("keeps a definition as its canonical JSON: the same one in another key order and layout is the same text, and no change over it", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const definition = definitionOf();
    // Its members the other way round, laid out with `indent`.
    const reordered = (indent: string) =>
      `${JSON.stringify(
        Object.fromEntries(
          Object.entries(
            z.record(z.string(), z.unknown()).parse(JSON.parse(definition))
          ).toReversed()
        ),
        null,
        indent
      )}\n`;
    // Saved, then published.
    await publishDefinition(env, ada, workflow.id, reordered("  "));
    const live = await workflowDraft(env, ada, workflow.id);
    const second = await editWorkflowDraft(env, ada, workflow.id, {
      revision: live.revision,
      source: reordered("\t"),
    });
    const draft = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id)
    );
    expect({
      live: live.source,
      second: second.source,
      changed: draft.changed,
    }).toStrictEqual({
      live: definition,
      second: definition,
      changed: [],
    });
  });

  it("keeps a draft that isn't JSON as written, its problems and all", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const source = `${definitionOf().slice(0, -1)},\n  "steps": [`;
    await editWorkflowDraft(env, ada, workflow.id, { revision: 0, source });
    const read = await workflowDraft(env, ada, workflow.id);
    expect({
      source: read.source,
      problems: read.problems.length > 0,
      diagram: read.diagram,
    }).toStrictEqual({ source, problems: true, diagram: null });
  });

  it("keeps the first of two edits of the same revision, and refuses the second", async () => {
    const ada = await person("builder");
    const bo = await person("builder");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bo.userId,
      role: "builder",
    });
    const first = definitionOf({ status: "ada" });
    const second = definitionOf({ status: "bo" });
    const outcomes = await Promise.all([
      outcome(
        editWorkflowDraft(env, ada, workflow.id, {
          revision: 0,
          source: first,
        })
      ),
      outcome(
        editWorkflowDraft(env, bo, workflow.id, {
          revision: 0,
          source: second,
        })
      ),
    ]);
    expect(outcomes.toSorted()).toStrictEqual(["draft.conflict", "ok"]);
    const kept = await workflowDraft(env, ada, workflow.id);
    expect({
      revision: kept.revision,
      source: outcomes[0] === "ok" ? first : second,
    }).toStrictEqual({ revision: 1, source: kept.source });
    // An edit of the revision it read lands; one of an older one doesn't.
    await expect(
      outcome(
        editWorkflowDraft(env, bo, workflow.id, {
          revision: 0,
          source: second,
        })
      )
    ).resolves.toBe("draft.conflict");
    await expect(
      outcome(
        editWorkflowDraft(env, bo, workflow.id, {
          revision: 1,
          source: second,
        })
      )
    ).resolves.toBe("ok");
    // A stale edit is refused, however far the draft moved since.
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 2,
      source: "{",
    });
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 3,
      source: "{ still",
    });
    const stale = await outcome(
      editWorkflowDraft(env, bo, workflow.id, {
        revision: 2,
        source: second,
      })
    );
    const latest = await workflowDraft(env, ada, workflow.id);
    expect({
      stale,
      revision: latest.revision,
      source: latest.source,
    }).toStrictEqual({
      stale: "draft.conflict",
      revision: 4,
      source: "{ still",
    });
  });

  it("draws a loop's steps as its scope for each item, as far as it nests", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const saved = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: definitionOf({
        steps: [
          {
            id: "each",
            type: "forEach",
            items: { $expr: "[1, 2]" },
            while: { $expr: "item < 2" },
            do: [
              waitStep("pause"),
              {
                id: "inner",
                type: "forEach",
                items: { $expr: "[3]" },
                do: [waitStep("deep")],
              },
            ],
          },
        ],
      }),
    });
    expect({
      problems: saved.problems,
      scopes: drawn(saved.diagram?.tasks[0]?.scopes),
    }).toStrictEqual({
      problems: [],
      scopes: [
        {
          kind: "each",
          name: "item",
          // Its `while` decides, as it runs, whether the next item does.
          guarded: true,
          tasks: [
            { id: "pause", scopes: [] },
            {
              id: "inner",
              scopes: [
                {
                  kind: "each",
                  name: "item",
                  guarded: false,
                  tasks: [{ id: "deep", scopes: [] }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("draws the path a branch names by its name, the branch itself by it where it has no title", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const saved = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: definitionOf({
        steps: [
          branchStep("first", { title: "Choose", case: "Standard" }),
          branchStep("second", { case: "Review" }),
          branchStep("third", {}),
        ],
      }),
    });
    expect({
      problems: saved.problems,
      drawn: saved.diagram?.tasks.map(({ label, scopes }) => [
        label,
        scopes[0]?.name,
      ]),
    }).toStrictEqual({
      problems: [],
      drawn: [
        ["Choose", "Standard"],
        ["Review", "Review"],
        [null, null],
      ],
    });
  });

  it("keeps text that doesn't pass with its problems, never drawn or published", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const good = definitionOf({ steps: [waitStep("finish")] });
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: good,
    });
    const secret = `secret-${unique()}`;
    const invalid = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 1,
      source: definitionOf({
        steps: [waitStep("finish", { unknown: secret })],
      }),
    });
    const incomplete = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 2,
      source: good.slice(0, 40),
    });
    expect({
      invalid: invalid.problems.map(
        ({ code, pointer }) => `${code} ${pointer}`
      ),
      invalidDiagram: invalid.diagram,
      incomplete: incomplete.problems.map(({ code }) => code),
      incompleteDiagram: incomplete.diagram,
      leaked: JSON.stringify(invalid.problems).includes(secret),
    }).toStrictEqual({
      invalid: ["workflow.unknown_property /steps/0/unknown"],
      invalidDiagram: null,
      incomplete: ["schema.invalid"],
      incompleteDiagram: null,
      leaked: false,
    });
    // Only the draft as it is publishes, and only once it passes: an
    // earlier revision conflicts, as an edit of it would.
    await expect(outcome(publishAt(ada, workflow.id, 3))).resolves.toBe(
      "workflow.definition_invalid"
    );
    await expect(outcome(publishAt(ada, workflow.id, 1))).resolves.toBe(
      "draft.conflict"
    );
    await expect(workflowVersions(env, ada, workflow.id)).resolves.toHaveLength(
      0
    );
  });

  it("keeps an expression that reads what the schemas don't declare, or compares a number with a string, with its problem at its pointer, and never publishes it, `state` and `output` read as typed", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const model = `summary-${unique()}`;
    await publishCatalogContract(env, await identityOf("admin"), {
      key: model,
      kind: "model",
    });
    const typed = (status: string, refuse: string) =>
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({
          who: { kind: "string" },
          count: { kind: "number" },
        }),
        returns: objectSchema({ status: { kind: "string" } }),
        result: { status: { $expr: status } },
        bindings: { model: { contract: model } },
        // What it keeps between runs, read as `state`, typed by its schema.
        state: { count: { kind: "number" }, line: { kind: "string" } },
        steps: [
          {
            id: "greet",
            type: "generate",
            instructions: "Greet them.",
            input: { who: { $expr: "args.who" } },
            returns: objectSchema({ line: { kind: "string" } }),
            // `output` in its state: the answer, as it keeps it.
            state: {
              count: { $expr: "(state.count ?? 0) + 1" },
              line: { $expr: "output.line" },
            },
          },
          {
            id: "refuse",
            type: "raise",
            if: { $expr: refuse },
            error: { code: "test.too_many", message: "Failed." },
          },
        ],
      });
    const good = typed(
      '"Hello, " + args.who + (state.line ?? "")',
      "args.count > (state.count ?? 3)"
    );
    const passed = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: good,
    });
    // A state key reads its schema's type: a number is no string.
    const mistyped = typed("args.missing.x", 'state.count === "many"');
    const kept = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 1,
      source: mistyped,
    });
    const published = await outcome(
      publishDefinition(env, ada, workflow.id, mistyped)
    );
    expect({
      passed: passed.problems,
      problems: kept.problems.map(({ code, pointer, message }) => ({
        code,
        pointer,
        at: /\(TS\d+, line \d+, column \d+\)$/u.exec(message)?.[0],
      })),
      diagram: kept.diagram,
      // Not a value of the definition: the literal it compared with.
      leaked: JSON.stringify(kept.problems).includes("many"),
      published,
    }).toStrictEqual({
      passed: [],
      problems: [
        {
          code: "expression.type",
          pointer: "/steps/1/if/$expr",
          at: "(TS2367, line 1, column 1)",
        },
        {
          code: "expression.type",
          pointer: "/result/status/$expr",
          at: "(TS2339, line 1, column 6)",
        },
      ],
      diagram: null,
      leaked: false,
      published: "workflow.definition_invalid",
    });
  });

  it("finds a contract too large for a version, so a draft that passes publishes", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // Names as long as a schema allows, until the contract outgrows a
    // version's row while the definition stays within its own bound.
    const properties = Object.fromEntries(
      Array.from({ length: 3000 }, (_, index) => [
        `p${String(index).padStart(4, "0")}${"n".repeat(59)}`,
        { kind: "string" },
      ])
    );
    const source = canonicalText({
      ...JSON.parse(definitionOf()),
      args: { kind: "object", fields: properties },
    });
    const saved = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source,
    });
    expect({
      problems: saved.problems.map(({ code, pointer }) => `${code} ${pointer}`),
      diagram: saved.diagram,
    }).toStrictEqual({
      problems: ["contract.too_large /args"],
      diagram: null,
    });
  });

  it("refuses a draft past 1 MiB of UTF-8, however few characters it has", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // Under a million characters, each three bytes in UTF-8.
    await expect(
      outcome(
        editWorkflowDraft(env, ada, workflow.id, {
          revision: 0,
          source: "界".repeat(700_000),
        })
      )
    ).resolves.toBe("workflow.resource_invalid");
  });

  it("refuses a step edit that takes it past 1 MiB, keeping the draft at its revision", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // Within the bound, and the step edit's alone too: the two together
    // are past it.
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: definitionOf({
        steps: [waitStep("finish", { title: "t".repeat(600_000) })],
      }),
    });
    const refused = await outcome(
      editWorkflowStep(env, ada, workflow.id, {
        revision: 1,
        edit: {
          kind: "insert",
          list: "/steps",
          index: 0,
          id: "greet",
          step: { type: "wait", for: "1 second", title: "t".repeat(600_000) },
        },
      })
    );
    const read = await workflowDraft(env, ada, workflow.id);

    expect({ refused, revision: read.revision }).toStrictEqual({
      refused: "workflow.resource_invalid",
      revision: 1,
    });
  });

  it("finds a definition past 1 MiB that no edit of a draft wrote, such as a blueprint's, too large", async () => {
    const source = definitionOf({
      steps: [waitStep("finish", { title: "t".repeat(1024 * 1024) })],
    });

    await expect(
      definitionProblems(env, undefined, source, `blueprint-${unique()}`)
    ).resolves.toStrictEqual({
      problems: [
        {
          code: "workflow.too_large",
          message: "A workflow is at most 1 MiB of UTF-8.",
          pointer: "",
          remedy: "Make the workflow smaller: move large constants into data.",
        },
      ],
    });
  });

  it("keeps text whose problems would outgrow its row, with a short problem in their place", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // A parameter whose name every character of which a JSON Pointer
    // escapes as two: its problem alone is larger than the text.
    const source = canonicalText({
      ...JSON.parse(definitionOf()),
      params: {
        ["/".repeat(750_000)]: { label: "Name", type: { kind: "string" } },
      },
    });
    const saved = await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source,
    });
    const read = await workflowDraft(env, ada, workflow.id);
    expect({
      revision: read.revision,
      kept: read.source === source,
      problems: read.problems.map(({ code, pointer }) => `${code} ${pointer}`),
      answered: saved.problems,
    }).toStrictEqual({
      revision: 1,
      kept: true,
      problems: ["definition.problems_too_large /"],
      answered: read.problems,
    });
  });

  it("is written whole over `/rpc` only by its builders, over the revision read, never as files through `drafts.write`", async () => {
    const [ada, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const { id } = await ada.api.workflowResources.create(`files-${unique()}`);
    const subject = { kind: "workflow", id } as const;
    await ada.api.workflowResources.members.add(id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const asFiles = await outcome(
      ada.api.drafts.write(subject, 0, { "workflow.json": definitionOf() })
    );
    const byUser = await outcome(
      user.api.workflowResources.edit(id, {
        revision: 0,
        source: definitionOf(),
      })
    );
    const saved = await ada.api.workflowResources.edit(id, {
      revision: 0,
      source: definitionOf(),
    });
    const stale = await outcome(
      ada.api.workflowResources.edit(id, {
        revision: 0,
        source: definitionOf({ status: "late" }),
      })
    );
    const draft = await ada.api.drafts.get(subject);
    expect({
      asFiles,
      byUser,
      saved: [saved.revision, saved.problems],
      stale,
      revision: draft.revision,
    }).toStrictEqual({
      asFiles: "draft.invalid",
      byUser: "role.forbidden",
      saved: [1, []],
      stale: "draft.conflict",
      revision: 1,
    });
  });

  it("shows a version's definition as an App's, and diffs two versions' definitions as one entry named definition, with no files", async () => {
    const ada = await signedInApi(idp, "builder");
    const { id } = await ada.api.workflowResources.create(`shown-${unique()}`);
    const subject = { kind: "workflow", id } as const;
    const published = async (text: string) => {
      const { revision } = await ada.api.drafts.get(subject);
      await ada.api.workflowResources.edit(id, { revision, source: text });
      return await ada.api.drafts.publish(subject, revision + 1);
    };
    await published(definitionOf({ status: "one" }));
    await published(definitionOf({ status: "two" }));
    const [one, two] = await Promise.all([
      ada.api.versions.definition(subject, 1),
      ada.api.versions.definition(subject, 2),
    ]);

    expect({
      one,
      two,
      files: await ada.api.versions.files(subject, 2),
      diff: await ada.api.versions.diff(subject, 1, 2),
    }).toStrictEqual({
      one: definitionOf({ status: "one" }),
      two: definitionOf({ status: "two" }),
      files: {},
      diff: [
        {
          path: "definition",
          change: "modified",
          before: laidOut(definitionOf({ status: "one" })),
          after: laidOut(definitionOf({ status: "two" })),
        },
      ],
    });
  });

  it("is read and edited only by the workflow's builders", async () => {
    const ada = await person("builder");
    const user = await person("builder");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const edit = {
      revision: 0,
      source: definitionOf(),
    };
    expect({
      read: await outcome(workflowDraft(env, user, workflow.id)),
      edit: await outcome(editWorkflowDraft(env, user, workflow.id, edit)),
      publish: await outcome(publishAt(user, workflow.id, 0)),
    }).toStrictEqual({
      read: "role.forbidden",
      edit: "role.forbidden",
      publish: "role.forbidden",
    });
  });

  it("refuses a save by someone without a role in the workflow before reading any App it names", async () => {
    const ada = await person("builder");
    const outsider = await person("builder");
    const workflow = await workflowOf(ada);
    const source = canonicalText({
      ...JSON.parse(definitionOf()),
      bindings: {
        apps: {
          notes: {
            app: crypto.randomUUID(),
            functions: { fn_1: "notes.old" },
          },
        },
      },
    });
    let appReads = 0;
    const counting = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, property): unknown =>
          property === "prepare"
            ? (sql: string) => {
                if (sql.includes('from "apps"')) {
                  appReads += 1;
                }
                return target.prepare(sql);
              }
            : Reflect.get(target, property),
      }),
    };
    const refused = await outcome(
      editWorkflowDraft(counting, outsider, workflow.id, {
        revision: 0,
        source,
      })
    );
    const readByOutsider = appReads;
    // Its builder's save of the same text reads the App it names.
    await editWorkflowDraft(counting, ada, workflow.id, {
      revision: 0,
      source,
    });
    expect({
      refused,
      readByOutsider,
      readByBuilder: appReads > readByOutsider,
    }).toStrictEqual({
      refused: "workflow.resource_unavailable",
      readByOutsider: 0,
      readByBuilder: true,
    });
  });

  it("keeps each edit as a checkpoint, audits each, and goes with its workflow", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    for (const [revision, source] of [
      definitionOf(),
      definitionOf({ status: "again" }),
      "{",
      "{ not yet",
    ].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one edit after the other
      await editWorkflowDraft(env, ada, workflow.id, { revision, source });
    }
    const kept = await storedCheckpoints(workflow.id);
    const events = await allEvents({ kind: "workflow", id: workflow.id });
    const audited = events.filter(
      (event) =>
        event.action === "draft.saved" && event.target?.id === workflow.id
    );
    expect({ kept, audited: audited.length }).toStrictEqual({
      kept: 4,
      audited: 4,
    });
    await deleteWorkflowResource(env, ada, workflow.id);
    await expect(
      Promise.all([
        storedCheckpoints(workflow.id),
        storedCheckpoints(workflow.id, "blobs"),
        outcome(workflowDraft(env, ada, workflow.id)),
      ])
    ).resolves.toStrictEqual([0, 0, "workflow.resource_unavailable"]);
  });
});

/** A definition that passes, with an expression no check has met before. */
const unmetDefinition = (): string =>
  definitionOf({
    steps: [
      {
        id: "greet",
        type: "if",
        condition: { $expr: `args.who === "${unique()}"` },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [waitStep("pause")],
      },
    ],
  });

/**
 * What `run` answers, and how many expression checks it made: each reads
 * its kept answer once.
 */
const counted = async <T>(
  run: () => Promise<T>
): Promise<{ answer: T; checks: number }> => {
  const reads = vi.spyOn(env.FILES, "get");
  try {
    const answer = await run();
    const checks = reads.mock.calls.filter(([key]) =>
      key.includes("/type-check/")
    ).length;
    return { answer, checks };
  } finally {
    reads.mockRestore();
  }
};

// A draft's check needs the type checker, an outside system: while it
// can't run, an edit is saved all the same and a read opens the draft,
// each answered as not checked yet, never as a verdict, and checked again
// at the next read. A test run and a publish check for themselves, and
// refuse it until it can be checked.
describe("a draft whose check can't run", () => {
  it("saves a person's edit and opens it as not checked yet, never tests or publishes it, and checks it at the next read", async () => {
    const ada = await signedInApi(idp, "builder");
    const by = await memberOf(env, ada.userId);
    if (by === undefined) {
      throw new Error("Expected Ada to be a member");
    }
    const { id } = await ada.api.workflowResources.create(`down-${unique()}`);
    const subject = { kind: "workflow", id } as const;
    const source = unmetDefinition();
    const { LOADER: loader } = env;
    env.LOADER = checkerDown(loader);
    let down: Record<string, unknown>;
    try {
      const saved = await editWorkflowDraft(env, by, id, {
        revision: 0,
        source,
      });
      const opened = await ada.api.workflowResources.draft(id);
      down = {
        saved: [saved.revision, saved.diagram, saved.problems],
        opened: [opened.revision, opened.source === source, opened.problems],
        test: await outcome(
          ada.api.workflowResources.startCandidateRun(id, {
            revision: 1,
            args: { who: "Ada" },
            fixtures: {},
          })
        ),
        publish: await outcome(ada.api.drafts.publish(subject, 1)),
      };
    } finally {
      env.LOADER = loader;
    }
    const unchecked = [
      {
        code: "definition.unchecked",
        message: "Saved, but not checked yet: the check couldn't run just now.",
        pointer: "",
        remedy: "Read the draft again in a moment to check it.",
      },
    ];
    const checked = await ada.api.workflowResources.draft(id);
    expect({
      ...down,
      checked: [checked.revision, checked.problems, checked.diagram !== null],
      versions: await ada.api.versions.list(subject),
    }).toStrictEqual({
      saved: [1, null, unchecked],
      opened: [1, true, unchecked],
      test: "workflow.build_slow",
      publish: "workflow.build_slow",
      checked: [1, [], true],
      versions: [],
    });
  });

  it("saves an edit whose Apps can't be read now, as given and not checked yet, and checks it at the next read", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const source = canonicalText({
      ...JSON.parse(definitionOf()),
      bindings: {
        apps: {
          notes: {
            app: crypto.randomUUID(),
            functions: { fn_1: "notes.old" },
          },
        },
      },
    });
    // The database failing as the App is read: an outside fault.
    let appReads = 0;
    const failing = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, property): unknown =>
          property === "prepare"
            ? (sql: string) => {
                if (sql.includes('from "apps"')) {
                  appReads += 1;
                  throw new Error("D1_ERROR: the database is unavailable");
                }
                return target.prepare(sql);
              }
            : Reflect.get(target, property),
      }),
    };
    const saved = await editWorkflowDraft(failing, ada, workflow.id, {
      revision: 0,
      source,
    });
    const read = await workflowDraft(env, ada, workflow.id);
    expect({
      saved: [
        saved.revision,
        saved.source === source,
        saved.problems.map(({ code }) => code),
      ],
      // Read once: its check answers what the save found, reading nothing again.
      appReads,
      // No such App: checked now, it offers no function.
      read: [read.revision, read.problems.length > 0, read.problems[0]?.code],
    }).toStrictEqual({
      saved: [1, true, ["definition.unchecked"]],
      appReads: 1,
      read: [1, true, expect.not.stringMatching("definition.unchecked")],
    });
  });

  it("checks each save once, and still answers what it finds without refusing the save", async () => {
    const ada = await person("builder");
    const { id } = await workflowOf(ada);
    const passing = await counted(
      async () =>
        await editWorkflowDraft(env, ada, id, {
          revision: 0,
          source: unmetDefinition(),
        })
    );
    // A number compared with a string: the definition's own fault.
    const mistyped = definitionOf({
      steps: [
        {
          id: "greet",
          type: "if",
          condition: {
            $expr: `args.who === ${String(Number.parseInt(unique(), 16))}`,
          },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [waitStep("pause")],
        },
      ],
    });
    const failing = await counted(
      async () =>
        await editWorkflowDraft(env, ada, id, {
          revision: 1,
          source: mistyped,
        })
    );
    const read = await workflowDraft(env, ada, id);
    expect({
      checks: [passing.checks, failing.checks],
      passing: passing.answer.problems,
      failing: [
        failing.answer.revision,
        failing.answer.problems.map(({ code }) => code),
      ],
      read: [read.revision, read.source === mistyped],
    }).toStrictEqual({
      checks: [1, 1],
      passing: [],
      failing: [2, ["expression.type"]],
      read: [2, true],
    });
  });
});

/**
 * A builder's workflow with `live` published, and a draft of another
 * format written over it (`olderDefinition`): at `revision`.
 */
const olderDraft = async (live: string) => {
  const ada = await signedInApi(idp, "builder");
  const by = await memberOf(env, ada.userId);
  if (by === undefined) {
    throw new Error("Expected Ada to be a member");
  }
  const { id } = await ada.api.workflowResources.create(`older-${unique()}`);
  await publishDefinition(env, by, id, live);
  const { revision } = await ada.api.workflowResources.draft(id);
  await ada.api.workflowResources.edit(id, {
    revision,
    source: olderDefinition,
  });
  return { ada, id, revision: revision + 1 };
};

// A draft of another format: JSON naming another `$schema`. It reads as
// written, refused by the check for its format, never as another
// definition in its place, its live version's outdated or not; a test run
// and a publish of it are refused, and writing it again in this format
// passes. The agent's read is agent-workflow-build.test.ts's.
describe("a draft of another format", () => {
  it("reads as written with its format refused, a test run and a publish refused, until it is written again", async () => {
    const live = definitionOf({ status: "live" });
    const { ada, id, revision } = await olderDraft(live);
    const read = await ada.api.workflowResources.draft(id);
    const test = await outcome(
      ada.api.workflowResources.startCandidateRun(id, {
        revision,
        args: { who: "Ada" },
        fixtures: {},
      })
    );
    const published = await outcome(
      ada.api.drafts.publish({ kind: "workflow", id }, revision)
    );
    const fixed = await ada.api.workflowResources.edit(id, {
      revision,
      source: live,
    });
    expect({
      read: [
        read.revision,
        read.source === canonicalText(JSON.parse(olderDefinition)),
        read.problems.some(({ code }) => code === "workflow.version"),
        read.outdated,
      ],
      test,
      published,
      fixed: [fixed.revision, fixed.problems],
    }).toStrictEqual({
      read: [revision, true, true, undefined],
      test: "workflow.definition_invalid",
      published: "workflow.definition_invalid",
      fixed: [revision + 1, []],
    });
  });

  it("reads as written when its live version is outdated too", async () => {
    const { ada, id, revision } = await olderDraft(definitionOf());
    await storedBefore(id);
    const read = await ada.api.workflowResources.draft(id);
    expect([
      read.revision,
      read.source === canonicalText(JSON.parse(olderDefinition)),
      read.problems.some(({ code }) => code === "workflow.version"),
      read.outdated,
    ]).toStrictEqual([revision, true, true, undefined]);
  });
});

// One step edited by a chat's agent (workflow-steps.ts,
// `editWorkflowStep`): saved as the draft's next revision and checked like
// any edit, from the draft before any edit too; only a step, or a list of
// steps, as the diagram names them, never anything else of the definition
// or a prototype, and never a step's ID; a revision someone replaced
// refused.
describe("a step edited by the agent", () => {
  it("inserts and changes a step as the draft's next revision, nested ones too, keeping its ID", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    await publishDefinition(
      env,
      ada,
      workflow.id,
      definitionOf({
        steps: [
          {
            id: "group",
            type: "if",
            condition: { $expr: "args.who === 'ada'" },
            // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
            then: [waitStep("inner")],
          },
          waitStep("finish"),
        ],
      })
    );
    // Published through the draft, which is at this revision since.
    const { revision: start } = await workflowDraft(env, ada, workflow.id);
    const inserted = await editWorkflowStep(env, ada, workflow.id, {
      revision: start,
      edit: {
        kind: "insert",
        list: "/steps",
        index: 0,
        id: "greet",
        step: { type: "wait", for: "2 seconds" },
      },
    });
    const otherwise = await editWorkflowStep(env, ada, workflow.id, {
      revision: start + 1,
      edit: {
        kind: "insert",
        list: "/steps/1/else",
        index: 0,
        id: "elsewhere",
        step: { type: "wait", for: "3 seconds" },
      },
    });
    const changed = await editWorkflowStep(env, ada, workflow.id, {
      revision: start + 2,
      edit: {
        kind: "change",
        pointer: "/steps/1/then/0",
        // A rename is a title: the ID it names is ignored.
        step: { id: "renamed", type: "wait", for: "4 seconds", title: "Pause" },
      },
    });
    const source: unknown = JSON.parse(changed.source);

    expect({
      inserted: {
        revision: inserted.revision,
        problems: inserted.problems,
        steps: inserted.diagram?.tasks.map(({ id }) => id),
      },
      otherwise: otherwise.diagram?.tasks[1]?.scopes.map(
        ({ kind, tasks }) => `${kind} ${tasks.map(({ id }) => id).join(",")}`
      ),
      changed: {
        revision: changed.revision,
        problems: changed.problems,
        drawn: changed.diagram !== null,
      },
      steps:
        typeof source === "object" && source !== null && "steps" in source
          ? source.steps
          : undefined,
    }).toStrictEqual({
      inserted: {
        revision: start + 1,
        problems: [],
        steps: ["greet", "group", "finish"],
      },
      otherwise: ["then inner", "else elsewhere"],
      changed: { revision: start + 3, problems: [], drawn: true },
      steps: [
        { id: "greet", type: "wait", for: "2 seconds" },
        {
          id: "group",
          type: "if",
          condition: { $expr: "args.who === 'ada'" },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [
            { id: "inner", type: "wait", for: "4 seconds", title: "Pause" },
          ],
          else: [{ id: "elsewhere", type: "wait", for: "3 seconds" }],
        },
        { id: "finish", type: "wait", for: "1 second" },
      ],
    });
  });

  it("draws an early end that lacks part of its result, to be filled in, but tests and publishes it only once it is", async () => {
    const ada = await person("builder");
    const { id } = await workflowOf(ada);
    const who = { $expr: "args.who" };
    const saved = async (revision: number, result: unknown) => {
      const draft = await editWorkflowDraft(env, ada, id, {
        revision,
        source: endingWith(result),
      });
      return {
        drawn: draft.diagram?.tasks.map(({ id: step }) => step),
        problems: draft.problems.map(({ code, pointer }) => [code, pointer]),
      };
    };
    const refusals = async (revision: number) => ({
      tested: await outcome(
        startCandidateRun(env, ada, id, {
          revision,
          args: { who: "Ada" },
          fixtures: {},
        })
      ),
      published: await outcome(publishAt(ada, id, revision)),
    });
    const refused = {
      tested: "workflow.definition_invalid",
      published: "workflow.definition_invalid",
    };
    const lacking = await saved(0, { who, note: null });
    const lackingRefusals = await refusals(1);
    const wrong = await saved(1, { who, note: null, paid: null });
    const wrongRefusals = await refusals(2);
    const filled = await saved(2, { who, note: null, paid: false });
    const { version } = await publishAt(ada, id, 3);

    expect({
      lacking,
      lackingRefusals,
      wrong,
      wrongRefusals,
      filled,
      version,
    }).toStrictEqual({
      lacking: {
        drawn: [idleStep.id, "declined"],
        problems: [["end.missing_result", "/steps/1/result/paid"]],
      },
      lackingRefusals: refused,
      wrong: {
        drawn: undefined,
        problems: [["workflow.result_type", "/steps/1/result"]],
      },
      wrongRefusals: refused,
      filled: { drawn: [idleStep.id, "declined"], problems: [] },
      version: 1,
    });
  });

  it("keeps a step the format refuses with its problems, never drawn", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: definitionOf({ steps: [waitStep("finish")] }),
    });
    const refused = await editWorkflowStep(env, ada, workflow.id, {
      revision: 1,
      edit: {
        kind: "change",
        pointer: "/steps/0",
        step: { type: "nonsense" },
      },
    });

    expect({
      revision: refused.revision,
      problems: refused.problems.length > 0,
      diagram: refused.diagram,
    }).toStrictEqual({ revision: 2, problems: true, diagram: null });
  });

  it("edits only a step or a list of steps, of the revision read, for the workflow's builders", async () => {
    const ada = await person("builder");
    const reader = await person("user");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 0,
      source: definitionOf({ steps: [waitStep("finish")] }),
    });
    const step = { type: "wait", for: "5 seconds" };
    const change = async (pointer: string, revision = 1) => {
      const refused = await outcome(
        editWorkflowStep(env, ada, workflow.id, {
          revision,
          edit: { kind: "change", pointer, step },
        })
      );
      return refused;
    };
    const insert = async (list: string, index = 0) => {
      const refused = await outcome(
        editWorkflowStep(env, ada, workflow.id, {
          revision: 1,
          edit: { kind: "insert", list, index, id: "added", step },
        })
      );
      return refused;
    };
    const refusals = {
      notAStep: await change("/args/fields"),
      theList: await change("/steps"),
      pastTheEnd: await change("/steps/1"),
      leadingZero: await change("/steps/00"),
      prototype: await change("/__proto__/0"),
      notAList: await insert("/args"),
      listItsTypeHasNot: await insert("/steps/0/then"),
      beyondTheList: await insert("/steps", 2),
      stale: await change("/steps/0", 0),
      user: await outcome(
        editWorkflowStep(env, reader, workflow.id, {
          revision: 1,
          edit: { kind: "change", pointer: "/steps/0", step },
        })
      ),
      invalid: await outcome(
        editWorkflowStep(env, ada, workflow.id, {
          revision: 1,
          edit: { kind: "rename", pointer: "/steps/0" },
        })
      ),
    };
    await editWorkflowDraft(env, ada, workflow.id, {
      revision: 1,
      source: "{ not yet",
    });
    const notJson = await change("/steps/0", 2);

    expect({
      refusals,
      notJson,
      kept: await storedCheckpoints(workflow.id),
    }).toStrictEqual({
      refusals: {
        notAStep: "workflow.step_not_found",
        theList: "workflow.step_not_found",
        pastTheEnd: "workflow.step_not_found",
        leadingZero: "workflow.step_not_found",
        prototype: "workflow.step_not_found",
        notAList: "workflow.step_not_found",
        listItsTypeHasNot: "workflow.step_not_found",
        beyondTheList: "workflow.step_not_found",
        stale: "draft.conflict",
        user: "role.forbidden",
        invalid: "workflow.resource_invalid",
      },
      notJson: "workflow.draft_not_json",
      kept: 2,
    });
  });
});
