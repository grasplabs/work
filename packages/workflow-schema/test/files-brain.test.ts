import { parseProgram } from "@grasp-os/runtime/check";
import { describe, expect, it } from "vite-plus/test";

import { checkWorkflow } from "../src/check.ts";
import { generateWorkflow } from "../src/generate.ts";
import { checked, fileSteps, withFiles } from "./fixtures.ts";

// Calls on the run's own files, on the Brain, and a connection
// call keeping a file or attaching run files, from their threat model
// (generate.ts, core's sealed-run.ts): each reaches only the binding
// and the action the document names, both sealed; a file's ID is the
// only thing an expression gives, and the host looks it up by the run's
// own; `into` and `from` name files bindings alone, sealed, and the
// code names the same. A Soul asked for a draft is the document's, by its
// ID: the code names its alias alone.

/** A node of a parsed module, as this file reads it. */
interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

/** Every node of `source`, a module, in order. */
const nodesOf = (source: string): Node[] => {
  const nodes: Node[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (typeof value !== "object" || value === null) {
      return;
    }
    if (isNode(value)) {
      nodes.push(value);
    }
    for (const [key, item] of Object.entries(value)) {
      if (key !== "loc" && key !== "start" && key !== "end") {
        visit(item);
      }
    }
  };
  visit(parseProgram(source, "ts").program);
  return nodes;
};

/** The dotted path of member expression `node` from its root name, if plain. */
const pathOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return undefined;
  }
  if (node.type === "Identifier") {
    return typeof node.name === "string" ? node.name : undefined;
  }
  if (node.type !== "MemberExpression" || node.computed === true) {
    return undefined;
  }
  const object = pathOf(node.object);
  const property = isNode(node.property) ? node.property.name : undefined;
  return object === undefined || typeof property !== "string"
    ? undefined
    : `${object}.${property}`;
};

/** The JSON literal `node` is, if it is one: what a declaration holds. */
const literalOf = (node: unknown): unknown => {
  if (!isNode(node)) {
    return undefined;
  }
  if (node.type === "Literal") {
    return node.value;
  }
  if (node.type === "ArrayExpression" && Array.isArray(node.elements)) {
    return node.elements.map((element: unknown) => literalOf(element));
  }
  if (node.type === "ObjectExpression" && Array.isArray(node.properties)) {
    return Object.fromEntries(
      node.properties.flatMap((property: unknown) => {
        if (!isNode(property) || !isNode(property.key)) {
          return [];
        }
        const { key } = property;
        const name = key.type === "Identifier" ? key.name : key.value;
        return typeof name === "string"
          ? [[name, literalOf(property.value)]]
          : [];
      })
    );
  }
  return undefined;
};

/**
 * Each `ctx` member call of `source`, by the step its options name: the
 * member it calls, and the files bindings it names (`into`, `from`).
 */
const callsOf = (source: string): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    nodesOf(source).flatMap((node) => {
      const member = pathOf(node.callee);
      const options = Array.isArray(node.arguments)
        ? literalOf(node.arguments[1])
        : undefined;
      if (
        node.type !== "CallExpression" ||
        member?.startsWith("ctx.") !== true ||
        typeof options !== "object" ||
        options === null ||
        !("step" in options)
      ) {
        return [];
      }
      const step: unknown = Reflect.get(options, "step");
      const into: unknown = Reflect.get(options, "into");
      const from: unknown = Reflect.get(options, "from");
      return [
        [
          String(step),
          {
            member,
            ...(into === undefined ? {} : { into }),
            ...(from === undefined ? {} : { from }),
          },
        ],
      ];
    })
  );

/** What `source`'s `defineWorkflow` declares as its bindings. */
const bindingsOf = (source: string): unknown =>
  literalOf(
    nodesOf(source).find(
      (node) =>
        node.type === "Property" &&
        isNode(node.key) &&
        node.key.name === "bindings"
    )?.value
  );

/** The codes of `document`'s problems by their pointers, or "ok". */
const codesAt = (document: unknown): unknown => {
  const result = checkWorkflow(document);
  return result.ok
    ? "ok"
    : Object.fromEntries(
        result.problems.map(({ pointer, code }) => [pointer, code])
      );
};

/** Each of `cases`' documents' problems, by the case's name. */
const codesOf = (cases: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(cases).map(([name, document]) => [name, codesAt(document)])
  );

const listed = {
  id: "listed",
  type: "call",
  files: "runFiles",
  action: "list",
  args: {},
};

const recalled = {
  id: "recalled",
  type: "call",
  brain: "handbook",
  action: "recall",
  args: { question: "refunds", budget: { tokens: 800 } },
};

const attachment = {
  id: "attachment",
  type: "call",
  connection: "mail",
  action: "mail.readAttachment",
  args: { message: "m1", attachment: "a1" },
  into: "runFiles",
};

/** Any number, as a matcher: an expression's slot, which its place decides. */
const aSlot: unknown = expect.any(Number);

/** What `fileSteps` generate: the module, and each step's task by its ID. */
const generated = () => {
  const generation = generateWorkflow(checked(withFiles(...fileSteps())));
  return {
    source: generation.source,
    task: (id: string) => generation.tasks.find((task) => task.id === id),
  };
};

describe("calls on the run's files and the Brain", () => {
  it("checks a call of each action, and connection calls keeping and attaching files", () => {
    expect(codesAt(withFiles(...fileSteps()))).toBe("ok");
  });

  it("refuses an action not on the fixed lists, and a call naming two members", () => {
    const twoMembers = { "/steps/5": "workflow.call_kind" };
    expect(
      codesOf({
        // An action's own (`open`, which an action's files use streams
        // by), or another kind's, is no member of `ctx.files` or
        // `ctx.brain`.
        open: withFiles({ ...listed, action: "open" }),
        brainDelete: withFiles({ ...recalled, action: "delete" }),
        remember: withFiles({ ...recalled, action: "remember" }),
        forget: withFiles({ ...recalled, action: "forget", brain: "brain" }),
        both: withFiles({ ...listed, connection: "mail" }),
        // `into` and `from` are a connection call's alone.
        filesInto: withFiles({ ...listed, into: "runFiles" }),
        brainFrom: withFiles({ ...recalled, from: "runFiles" }),
      })
    ).toStrictEqual({
      open: { "/steps/5/action": "workflow.unknown_action" },
      brainDelete: { "/steps/5/action": "workflow.unknown_action" },
      remember: { "/steps/5/action": "workflow.unknown_action" },
      forget: { "/steps/5/action": "workflow.unknown_action" },
      both: twoMembers,
      filesInto: twoMembers,
      brainFrom: twoMembers,
    });
  });

  it("refuses a binding of another kind or none, `into` and `from` included", () => {
    expect(
      codesOf({
        filesOnBrain: withFiles({ ...listed, files: "handbook" }),
        brainOnFiles: withFiles({ ...recalled, brain: "runFiles" }),
        filesNowhere: withFiles({ ...listed, files: "elsewhere" }),
        intoConnection: withFiles({ ...attachment, into: "mail" }),
        intoBrain: withFiles({ ...attachment, into: "handbook" }),
        fromNowhere: withFiles({ ...attachment, from: "nobody" }),
      })
    ).toStrictEqual({
      filesOnBrain: { "/steps/5/files": "workflow.binding_kind" },
      brainOnFiles: { "/steps/5/brain": "workflow.binding_kind" },
      filesNowhere: { "/steps/5/files": "workflow.unknown_binding" },
      intoConnection: { "/steps/5/into": "workflow.binding_kind" },
      intoBrain: { "/steps/5/into": "workflow.binding_kind" },
      fromNowhere: { "/steps/5/from": "workflow.unknown_binding" },
    });
  });

  it("reads the Brain by its own alias with nothing declared under it, and refuses it once anything is, an App's binding too", () => {
    const byDefault = { ...recalled, brain: "brain" };
    const withApp = withFiles(byDefault);
    expect(
      codesOf({
        declaringNothing: withFiles(byDefault),
        appUnderIt: {
          ...withApp,
          bindings: {
            ...withApp.bindings,
            apps: {
              brain: { app: "app-notes", functions: { fn_1: "notes.list" } },
            },
          },
        },
        filesUnderIt: {
          ...withApp,
          bindings: {
            ...withApp.bindings,
            files: { brain: { contract: "files" } },
          },
        },
      })
    ).toStrictEqual({
      declaringNothing: "ok",
      appUnderIt: { "/steps/5/brain": "workflow.binding_kind" },
      filesUnderIt: { "/steps/5/brain": "workflow.binding_kind" },
    });
  });

  it("refuses a sensitive parameter anywhere but a connection call's arguments", () => {
    expect(
      codesOf({
        recall: withFiles({
          ...recalled,
          args: { question: { $expr: "params.token" }, budget: { tokens: 8 } },
        }),
        write: withFiles({
          id: "written",
          type: "call",
          files: "runFiles",
          action: "write",
          args: {
            name: "token.txt",
            type: "text/plain",
            text: { $expr: "params.token" },
          },
        }),
      })
    ).toStrictEqual({
      recall: { "/steps/5/args/question/$expr": "workflow.sensitive" },
      write: { "/steps/5/args/text/$expr": "workflow.sensitive" },
    });
  });

  it("refuses a read that passes a sensitive parameter keeping a file, which could hold it", () => {
    const passing = {
      ...attachment,
      args: { message: { $expr: "params.token" }, attachment: "a1" },
    };
    const { into: _into, ...notKept } = passing;
    expect(
      codesOf({ kept: withFiles(passing), notKept: withFiles(notKept) })
    ).toStrictEqual({
      kept: { "/steps/5/into": "workflow.sensitive" },
      notKept: "ok",
    });
  });
});

const declared = (...steps: unknown[]) =>
  bindingsOf(generateWorkflow(checked(withFiles(...steps))).source);

describe("generating calls on the run's files and the Brain", () => {
  it("calls each step's member with its step, and a connection's files bindings as sealed", () => {
    expect(callsOf(generated().source)).toMatchObject({
      listed: { member: "ctx.files.runFiles.list" },
      notes: { member: "ctx.files.runFiles.read" },
      recalled: { member: "ctx.brain.handbook.recall" },
      chosen: { member: "ctx.brain.handbook.skills.select" },
      howTo: { member: "ctx.brain.handbook.skills.read" },
      summary: { member: "ctx.files.runFiles.write" },
      attachment: {
        member: "ctx.connections.mail.readAttachment",
        into: "runFiles",
      },
      forwarded: { member: "ctx.connections.mail.send", from: "runFiles" },
      removed: { member: "ctx.files.runFiles.delete" },
    });
  });

  it("declares only the actions its steps take, so no other is a member", () => {
    expect({
      some: declared({ ...listed }, { ...recalled }),
      every: declared(...fileSteps()),
    }).toMatchObject({
      some: { files: { runFiles: ["list"] }, brain: { handbook: ["recall"] } },
      every: {
        files: { runFiles: ["list", "read", "write", "delete"] },
        brain: { handbook: ["recall", "skills.select", "skills.read"] },
      },
    });
  });

  it("seals each files and Brain call's binding and action, its arguments a template, and a connection's files bindings only where the step names them", () => {
    const { task } = generated();
    const filesOf = (id: string) => {
      const sealed = task(id);
      return sealed?.kind === "call" && sealed.call.name === "grasp.connector"
        ? { into: sealed.call.into ?? null, from: sealed.call.from ?? null }
        : null;
    };
    expect({
      listed: task("listed"),
      notes: task("notes"),
      recalled: task("recalled"),
      howTo: task("howTo"),
      files: {
        attachment: filesOf("attachment"),
        forwarded: filesOf("forwarded"),
      },
    }).toMatchObject({
      listed: {
        kind: "call",
        call: {
          name: "grasp.files",
          binding: "runFiles",
          operation: "list",
          arguments: { literal: {} },
        },
      },
      notes: {
        call: {
          name: "grasp.files",
          binding: "runFiles",
          operation: "read",
          arguments: { object: [["file", { slot: aSlot }]] },
        },
      },
      recalled: {
        call: { name: "grasp.brain", binding: "handbook", operation: "recall" },
      },
      howTo: {
        call: {
          name: "grasp.brain",
          binding: "handbook",
          operation: "skills.read",
        },
      },
      files: {
        attachment: { into: "runFiles", from: null },
        forwarded: { into: null, from: "runFiles" },
      },
    });
  });
});

const ada = "tm_00000000-0000-4000-8000-000000000001";

const theSoul = { ada: { teammate: ada } };

const asked = {
  id: "reply",
  type: "call",
  teammate: "ada",
  action: "draft",
  args: {
    to: "ben@acme.test",
    subject: "Your order",
    task: { $expr: "listed.length + ' files came in'" },
  },
};

/** `withFiles(...steps)` binding Souls `teammates`, Ada unless given. */
const withSouls = (
  steps: unknown[],
  teammates: Record<string, unknown> = theSoul
) => {
  const document = withFiles(...steps);
  return { ...document, bindings: { ...document.bindings, teammates } };
};

describe("asking a Soul for a draft", () => {
  it("takes one draft of a Soul the document binds by its ID, and refuses any other", () => {
    expect(
      codesOf({
        asked: withSouls([listed, asked]),
        // A later step reads its answer.
        read: withSouls([
          listed,
          asked,
          { id: "kept", type: "value", value: { $expr: "reply.url" } },
        ]),
        unbound: withSouls([listed, { ...asked, teammate: "max" }]),
        otherKind: withSouls([listed, { ...asked, teammate: "handbook" }]),
        soulAsBrain: withSouls([{ ...recalled, brain: "ada" }]),
        otherAction: withSouls([listed, { ...asked, action: "send" }]),
        twoMembers: withSouls([listed, { ...asked, brain: "handbook" }]),
        notAnId: withSouls([listed, asked], { ada: { teammate: "Ada" } }),
        sharedAlias: withSouls([listed, { ...asked, teammate: "mail" }], {
          mail: { teammate: ada },
        }),
        sensitive: withSouls([
          {
            ...asked,
            args: { ...asked.args, task: { $expr: "params.token" } },
          },
        ]),
      })
    ).toStrictEqual({
      asked: "ok",
      read: "ok",
      unbound: { "/steps/6/teammate": "workflow.unknown_binding" },
      otherKind: { "/steps/6/teammate": "workflow.unknown_binding" },
      soulAsBrain: { "/steps/5/brain": "workflow.binding_kind" },
      otherAction: { "/steps/6/action": "workflow.unknown_action" },
      twoMembers: { "/steps/6": "workflow.call_kind" },
      notAnId: { "/bindings/teammates/ada/teammate": "workflow.invalid_name" },
      sharedAlias: { "/bindings/connectors/mail": "workflow.duplicate_alias" },
      sensitive: { "/steps/5/args/task/$expr": "workflow.sensitive" },
    });
  });

  it("calls it by its alias, and seals its ID and its arguments as a template", () => {
    const { source, tasks } = generateWorkflow(
      checked(withSouls([listed, asked]))
    );

    expect({
      call: callsOf(source).reply,
      bindings: bindingsOf(source),
      named: source.includes(ada),
      task: tasks.find(({ id }) => id === "reply"),
    }).toMatchObject({
      call: { member: "ctx.teammates.ada.draft" },
      bindings: { teammates: { ada: ["draft"] } },
      named: false,
      task: {
        kind: "call",
        call: {
          name: "grasp.teammate",
          binding: "ada",
          teammate: ada,
          operation: "draft",
          arguments: {
            object: [
              ["subject", { literal: "Your order" }],
              ["task", { slot: aSlot }],
              ["to", { literal: "ben@acme.test" }],
            ],
          },
        },
      },
    });
  });
});
