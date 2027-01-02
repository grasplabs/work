import { isRecord } from "@grasp-os/shared/json";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { loopRoot } from "@grasp-os/workflow-schema/format";

import { documentOf, stepRecordAt } from "./draft-document.ts";
import {
  exampleOf,
  fittedTo,
  sampleOf,
  shapeOfDescriptor,
  shapeOfSchema,
} from "./sample-values.ts";
import type {
  SampleDraft,
  SampleFault,
  SampleShape,
  SampleWords,
} from "./sample-values.ts";
import { emailReplyType } from "./step-bindings.ts";
import { replyAliases } from "./step-data.ts";
import { fieldReaders } from "./step-readers.ts";
import { noneCalled } from "./test-calls.ts";
import type { Called } from "./test-calls.ts";

// What a test of a draft is given, part by part, each filled in with the
// fields of sample-fields.tsx: what the run starts with, the settings it
// has no value for, and one answer for each step that would reach outside
// (`workflowCandidateStartSchema`), under its binding and the step's ID.
// What a person says is put in the form core checks: a file's bytes and
// their digest, the Brain's passages, a decision. Pure but for the digest.

/** What kind of answer a part gives, which says how it is put and shown. */
export type TestPartKind =
  | "start"
  | "settings"
  | "ai"
  | "app"
  | "file"
  | "brain"
  | "teammate"
  | "approval"
  | "reply"
  | "event";

export interface TestPart {
  /** Its place among the parts: a step's is the key core takes its answer by. */
  readonly key: string;
  readonly kind: TestPartKind;
  /** The step it answers: none for what the run starts with. */
  readonly step: DiagramTask | undefined;
  /** Whether what it answers is kept as one of the run's files. */
  readonly kept?: true;
  /** What the person fills in. */
  readonly shape: SampleShape;
  /** The answer their value makes. */
  readonly answer: (value: unknown) => unknown;
}

/** How a sample approval ends: answered, or by nobody before its time runs out. */
export const approvalAnswers = ["approved", "declined", "unanswered"] as const;
export type ApprovalAnswer = (typeof approvalAnswers)[number];

/** How a sample wait for an event ends: with one, or with none before its time runs out. */
export const eventAnswers = ["received", "none"] as const;
export type EventAnswer = (typeof eventAnswers)[number];

/** What is typed for each part, by its key. */
export type TestDrafts = Readonly<Record<string, SampleDraft>>;

/** The key of what the run starts with, and of its settings: no step's, which have a `/`. */
export const startKey = "start";
export const settingsKey = "settings";

const asIs = (value: unknown): unknown => value;
const nothing: SampleShape = { kind: "fixed", value: null };
const textShape: SampleShape = { kind: "text" };

/** Whether a person has anything to say for `part`. */
export const asks = ({ shape }: TestPart): boolean => shape.kind !== "fixed";

export const sampleFile = "sample.txt";
export const sampleSender = "alex@example.com";

/** The draft a test's Soul answers: none is made. */
const sampleDraft = {
  id: "tmdraft_00000000-0000-4000-8000-000000000000",
  url: "https://example.com/souls",
};

/** What a person says a file holds, as bytes in base64. */
const base64Of = (text: string): string =>
  btoa(
    Array.from(new TextEncoder().encode(text), (byte) =>
      String.fromCodePoint(byte)
    ).join("")
  );

/** The answer of a files step: a read's is a text file, whose digest core checks. */
const fileAnswer = (action: unknown) => async (value: unknown) => {
  if (action !== "read") {
    // Core makes up what a write gives; the run has no other files.
    return action === "list" ? { list: [] } : { [String(action)]: null };
  }
  const text = String(value);
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return {
    read: {
      file: {
        name: sampleFile,
        type: "text/plain",
        size: bytes.length,
        sha256: Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join(""),
      },
      text,
    },
  };
};

/** What the Brain answers `action`, from `value`, the passages or the words given. */
const brainAnswerOf = (action: unknown, value: unknown): unknown => {
  switch (action) {
    case "recall": {
      return {
        items: (Array.isArray(value) ? value : []).map(
          (text: unknown, index) => ({
            source: { producer: "upload", id: `sample-${String(index + 1)}` },
            version: 1,
            position: 0,
            text,
            whole: true,
            found: "words",
          })
        ),
        notFound: [],
        truncated: false,
      };
    }
    case "skills.select": {
      return { skills: [] };
    }
    case "skills.read": {
      return { scope: "company", name: "sample", version: 1, text: value };
    }
    case "entities.find": {
      return { entities: [], next: null };
    }
    default: {
      return null;
    }
  }
};

const brainShape = (action: unknown): SampleShape => {
  if (action === "recall") {
    return { kind: "list", item: textShape };
  }
  return action === "skills.read" ? textShape : nothing;
};

/** Any words do where nobody reads them. */
const plainWords: SampleWords = { now: new Date(0), text: () => "sample" };

/** What a read kept as a file answers: a text file, beside what else its action answers. */
const keptAnswer =
  (output: unknown) =>
  (value: unknown): unknown => {
    const shape = shapeOfSchema(output);
    const rest = sampleOf(shape, exampleOf(shape, "", plainWords));
    return {
      ...(rest.ok && isRecord(rest.value) ? rest.value : {}),
      name: sampleFile,
      contentType: "text/plain",
      encoding: "base64",
      content: base64Of(String(value)),
    };
  };

/** The part of a `call` step, by what it calls and what that answers, where it is known. */
const callPart = (
  step: Record<string, unknown>,
  task: DiagramTask,
  called: Called
): TestPart | undefined => {
  const { action } = step;
  if (typeof step.files === "string") {
    return {
      key: `${step.files}/${task.id}`,
      kind: "file",
      step: task,
      shape: action === "read" ? textShape : nothing,
      answer: fileAnswer(action),
    };
  }
  if (typeof step.brain === "string") {
    return {
      key: `${step.brain}/${task.id}`,
      kind: "brain",
      step: task,
      shape: brainShape(action),
      answer: (value) => brainAnswerOf(action, value),
    };
  }
  if (typeof step.teammate === "string") {
    return {
      key: `${step.teammate}/${task.id}`,
      kind: "teammate",
      step: task,
      shape: nothing,
      answer: () => sampleDraft,
    };
  }
  const target =
    typeof step.app === "string"
      ? `${step.app}/${String(step.function)}`
      : step.connection;
  if (typeof target !== "string") {
    return undefined;
  }
  const output = called.get(task.id)?.output ?? undefined;
  const part = {
    key: `${target}/${task.id}`,
    kind: "app",
    step: task,
  } as const;
  // A read kept as one of the run's files answers a file.
  return typeof step.into === "string"
    ? { ...part, kept: true, shape: textShape, answer: keptAnswer(output) }
    : { ...part, shape: shapeOfSchema(output), answer: asIs };
};

/** Whether step `task` may run more than once: in a loop, or in steps tried again as they fail. */
export const repeats = (
  source: string,
  tasks: readonly DiagramTask[],
  { pointer }: DiagramTask
): boolean =>
  tasks.some((outer) => {
    const within = (list: string): boolean =>
      pointer.startsWith(`${outer.pointer}/${list}/`);
    if (loopRoot(outer.kind) !== undefined) {
      return within("do");
    }
    if (outer.kind !== "try" || !within("try")) {
      return false;
    }
    const caught = stepRecordAt(source, outer.pointer)?.catch;
    return isRecord(caught) && caught.retry !== undefined;
  });

/** The decision contract every client has: it takes an answer with a comment or none. */
const plainApproval = "grasp/approval";

/**
 * Whether what is said with an answer to `step` matters to the draft: an
 * expression of it reads the comment, or its contract may ask for one.
 */
const takesComment = (
  source: string,
  { bindings }: Record<string, unknown>,
  step: Readonly<Record<string, unknown>>
): boolean => {
  const decisions = isRecord(bindings) ? bindings.decisions : undefined;
  const binding = isRecord(decisions)
    ? decisions[String(step.decision)]
    : undefined;
  return (
    (isRecord(binding) && binding.contract !== plainApproval) ||
    fieldReaders(source, String(step.id), "payload").length > 0
  );
};

/** What a person answers at a sample approval: how it ends, and a comment where that matters. */
const approvalShape = (comment: boolean): SampleShape => ({
  kind: "group",
  fields: [
    { name: "answer", shape: { kind: "choice", values: approvalAnswers } },
    ...(comment
      ? [{ name: "comment", shape: { kind: "text", start: "" } } as const]
      : []),
  ],
});

/** The answer as the decision page sends one: a comment, or nothing with it. */
const approvalAnswer = (value: unknown): unknown => {
  const { answer, comment } = isRecord(value) ? value : {};
  if (answer === "unanswered") {
    return { answered: false };
  }
  const words = typeof comment === "string" ? comment.trim() : "";
  return {
    answered: true,
    approved: answer === "approved",
    by: "test",
    value: words === "" ? null : { comment: words },
  };
};

const mailbox = (address: string) => ({ name: "", address });

/** A reply as a run's inbox takes one, from its sender's own domain. */
const replyData = (value: Record<string, unknown>) => {
  const from = String(value.from).trim();
  const [, domain] = from.split("@");
  return {
    id: "sample-reply",
    stored: null,
    from: mailbox(from),
    to: [],
    cc: [],
    subject: value.subject,
    date: null,
    text: value.message,
    truncated: false,
    attachments: [],
    authentication: {
      spf: null,
      dkim: null,
      dmarc:
        domain === undefined || domain === ""
          ? null
          : { result: "pass", domain: domain.toLowerCase() },
    },
  };
};

/** `data` without what `path` names, the detail core fills in with what the run waits for. */
const without = (
  data: Readonly<Record<string, unknown>>,
  [name = "", ...path]: readonly string[]
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(data).flatMap(([key, value]) => {
      if (key !== name) {
        return [[key, value]];
      }
      return path.length > 0 && isRecord(value)
        ? [[key, without(value, path)]]
        : [];
    })
  );

/** The part of a step that waits for an event: a reply to the run's mail, or one a source sends. */
const eventPart = (
  document: Record<string, unknown>,
  step: Readonly<Record<string, unknown>>,
  task: DiagramTask
): TestPart => {
  const alias = String(step.events);
  const reply = replyAliases(document).includes(alias);
  const types = [step.eventType]
    .flat()
    .filter((type): type is string => typeof type === "string");
  const { match } = step;
  const matched =
    isRecord(match) && typeof match.field === "string"
      ? match.field
          .split("/")
          .slice(1)
          .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
      : undefined;
  return {
    key: `${alias}/${task.id}`,
    kind: reply ? "reply" : "event",
    step: task,
    shape: {
      kind: "group",
      fields: [
        {
          name: "answer",
          shape: {
            kind: "choice",
            values: eventAnswers,
            // Only its source says what another event holds: none comes
            // until someone fills that in.
            start: reply ? "received" : "none",
          },
        },
        ...(reply
          ? ([
              { name: "from", shape: { kind: "text", start: sampleSender } },
              { name: "subject", shape: textShape },
              { name: "message", shape: textShape },
            ] as const)
          : ([
              ...(types.length > 1
                ? [
                    {
                      name: "type",
                      shape: { kind: "choice", values: types },
                    } as const,
                  ]
                : []),
              { name: "details", shape: { kind: "any", spare: "absent" } },
            ] as const)),
      ],
    },
    answer: (value) => {
      const given = isRecord(value) ? value : {};
      if (given.answer !== "received") {
        return { timedOut: true };
      }
      const data = reply ? replyData(given) : (given.details ?? {});
      return {
        timedOut: false,
        event: {
          type: given.type ?? types[0] ?? emailReplyType,
          data:
            matched === undefined || !isRecord(data)
              ? data
              : without(data, matched),
        },
      };
    },
  };
};

/** The part of step `task`, where it reaches outside. */
const stepPart = (
  source: string,
  document: Record<string, unknown>,
  task: DiagramTask,
  called: Called
): TestPart | undefined => {
  const step = stepRecordAt(document, task.pointer);
  switch (step?.type) {
    case "generate": {
      return {
        key: `ai/${task.id}`,
        kind: "ai",
        step: task,
        shape: shapeOfDescriptor(step.returns),
        answer: asIs,
      };
    }
    case "decide": {
      return {
        key: `${String(step.decision)}/${task.id}`,
        kind: "approval",
        step: task,
        shape: approvalShape(takesComment(source, document, step)),
        answer: approvalAnswer,
      };
    }
    case "call": {
      return callPart(step, task, called);
    }
    case "waitForEvent": {
      return eventPart(document, step, task);
    }
    default: {
      return undefined;
    }
  }
};

/** What the run starts with: none for a workflow that takes nothing. */
const startPart = (document: Record<string, unknown>): TestPart[] => {
  const shape = shapeOfDescriptor(
    document.args ?? { kind: "object", fields: {} }
  );
  return shape.kind === "group" && shape.fields.length === 0
    ? []
    : [
        {
          key: startKey,
          kind: "start",
          step: undefined,
          shape,
          answer: asIs,
        },
      ];
};

/** Whether a field of `descriptor` must be given: it has no default and can't be left out. */
export const mustBeGiven = (descriptor: Record<string, unknown>): boolean =>
  !Object.hasOwn(descriptor, "default") && descriptor.optional !== true;

/** The settings a test must be given: it never reads the values that are set, and uses the defaults of the rest. */
const settingsPart = (document: Record<string, unknown>): TestPart[] => {
  const fields = Object.entries(
    isRecord(document.params) ? document.params : {}
  ).flatMap(([name, param]) => {
    const type = isRecord(param) ? param.type : undefined;
    return isRecord(type) && mustBeGiven(type)
      ? [{ name, shape: shapeOfDescriptor(type) }]
      : [];
  });
  return fields.length === 0
    ? []
    : [
        {
          key: settingsKey,
          kind: "settings",
          step: undefined,
          shape: { kind: "group", fields },
          answer: asIs,
        },
      ];
};

/** Everything a test of the draft `source`, drawn as `tasks`, is given, in the order it runs, its calls answering as `called` says. */
export const testPartsOf = (
  source: string,
  tasks: readonly DiagramTask[],
  called: Called = noneCalled
): TestPart[] => {
  const document = documentOf(source);
  return [
    ...startPart(document),
    ...settingsPart(document),
    ...tasks.flatMap((task) => stepPart(source, document, task, called) ?? []),
  ];
};

/** What was typed, and the parts it was typed for. */
export interface TypedParts {
  readonly parts: readonly TestPart[];
  readonly drafts: TestDrafts;
}

/** What was typed as `parts` ask for it now: what still fits is kept. */
export const fittedDrafts = (
  parts: readonly TestPart[],
  typed: TypedParts | undefined,
  words: SampleWords
): TestDrafts =>
  Object.fromEntries(
    parts.map(({ key, shape }) => {
      const was = typed?.parts.find((part) => part.key === key);
      const draft = typed?.drafts[key];
      return [
        key,
        fittedTo(
          shape,
          was === undefined || draft === undefined
            ? undefined
            : { shape: was.shape, draft },
          "",
          words
        ),
      ];
    })
  );

/** What a test starts with, as core takes it but for the draft's revision. */
export interface TestInput {
  args: unknown;
  params: Record<string, unknown>;
  fixtures: Record<string, { result: unknown }>;
}

/**
 * What `parts` and what was typed for them make, or the first field that
 * can't be sent. One of a part that isn't `needed`, which the test may
 * never come to, is left out: the test stops there if it does.
 */
export const testInputOf = async (
  parts: readonly TestPart[],
  drafts: TestDrafts,
  needed: (part: TestPart) => boolean = () => true
): Promise<
  | { ok: true; input: TestInput }
  | { ok: false; key: string; fault: SampleFault }
> => {
  const input: TestInput = { args: {}, params: {}, fixtures: {} };
  for (const part of parts) {
    const read = sampleOf(part.shape, drafts[part.key] ?? "");
    if (!read.ok && !needed(part)) {
      continue;
    }
    if (!read.ok) {
      const { path, problem } = read;
      return { ok: false, key: part.key, fault: { path, problem } };
    }
    if (part.kind === "start") {
      input.args = read.value;
    } else if (part.kind === "settings") {
      input.params = isRecord(read.value) ? read.value : {};
    } else {
      // oxlint-disable-next-line no-await-in-loop -- a digest, one after another
      input.fixtures[part.key] = { result: await part.answer(read.value) };
    }
  }
  return { ok: true, input };
};

/** The samples that answer for someone, which decide where a run goes. */
export const deciding: ReadonlySet<TestPartKind> = new Set([
  "approval",
  "event",
  "reply",
]);

/** Those of `parts` a test used that reached the tasks `reached`, in the order it did. */
export const usedParts = (
  parts: readonly TestPart[],
  reached: readonly string[]
): TestPart[] =>
  [...new Set(reached)].flatMap((id) =>
    parts.filter(({ step }) => step?.id === id)
  );

/** How the samples in `typed` answer for someone, by step: what each decision or awaited event comes to. */
export const decisionsIn = ({
  parts,
  drafts,
}: TypedParts): ReadonlyMap<string, ApprovalAnswer | EventAnswer> =>
  new Map(
    parts.flatMap(({ key, kind, step }) => {
      const draft = drafts[key];
      const given =
        deciding.has(kind) &&
        typeof draft === "object" &&
        draft.kind === "group"
          ? draft.fields.answer
          : undefined;
      const answer = [...approvalAnswers, ...eventAnswers].find(
        (each) => each === given
      );
      return step === undefined || answer === undefined
        ? []
        : [[step.id, answer] as const];
    })
  );
