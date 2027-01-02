import { compactDescriptorZod } from "@grasp-os/runtime/host";
import type { Duration } from "@grasp-os/runtime/workflow";
import { decisionLimits } from "@grasp-os/shared/decisions";
import {
  knownErrorCodeMaxLength,
  knownErrorCodePattern,
  knownErrorMessageMaxLength,
  functionPathMaxLength,
  resourceAliasPattern,
} from "@grasp-os/shared/function-limits";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { isPlainObject, jsonPointerPattern } from "@grasp-os/shared/json";
import {
  eventTypePattern,
  sealedBuildLimits,
} from "@grasp-os/shared/sealed-builds";
import { stableIdPattern } from "@grasp-os/shared/store-limits";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { durationPattern } from "@grasp-os/shared/workflow-durations";
import { workflowStateKeyPattern } from "@grasp-os/shared/workflow-resources";
import { z } from "zod";

import type { ProblemCode } from "./check.ts";
import {
  actionPattern,
  brainActions,
  filesActions,
  forEachDescription,
  formatLimits,
  functionPathPattern,
  isMatchKey,
  maxMatchKeyLength,
  paramNamePattern,
  recipientPattern,
  repeatDescription,
  reservedStepIds,
  stateDeclarationDescription,
  stateDescription,
  stateStepTypes,
  stepIdPattern,
  stepListPaths,
  teammateActions,
  waitForEventDescription,
  workflowSchemaUrl,
} from "./format.ts";
import type {
  BrainAction,
  FilesAction,
  TeammateAction,
  Value,
} from "./format.ts";

// workflow/1's shape, as Zod schemas: what a document is checked
// against (check.ts) before anything else, and what its types are
// inferred from (format.ts). What a schema can't say (IDs unique,
// references to steps that ran, a binding of the step's kind) check.ts
// adds after it.
//
// Each rule says where it is declared what refusing it means: its
// problem's code, message and remedy (`Rule`), as its refinement's
// `params`. Zod's own issues (a property missing or unknown, a value of
// the wrong type or out of its bounds) check.ts names by their codes.
//
// Steps are told apart by `type`, so a problem names the step's own
// properties rather than every kind's, and a step kind joins the format as
// one more member of `step`'s union.

/** What refusing a rule means: its problem's code, message and remedy. */
export interface Rule {
  readonly code: ProblemCode;
  readonly message: string;
  readonly remedy: string;
}

/** `rule` as a refinement's options: its message, and itself as `params`. */
const refusing = (rule: Rule) => ({ message: rule.message, params: rule });

/**
 * Whether `pattern` (ECMAScript, as JSON Schema reads one) matches a
 * string, and it is none of `refused`.
 */
const matching = (
  pattern: string,
  refused: ReadonlySet<string> = new Set()
) => {
  const regExp = new RegExp(pattern, "u");
  return (text: string): boolean => regExp.test(text) && !refused.has(text);
};

/** A code point past the Basic Multilingual Plane: two UTF-16 code units. */
const astral = /[\u{10000}-\u{10FFFF}]/gu;

/** How many code points `text` holds: an emoji is one. */
const codePointsOf = (text: string): number =>
  text.length - (text.match(astral)?.length ?? 0);

/**
 * Text of `min` to `max` characters, counted in code points (so an emoji
 * is one character), as JSON Schema counts them and the host counts a
 * prompt's.
 */
const text = ({
  min = 0,
  max,
}: {
  readonly min?: number;
  readonly max: number;
}) =>
  z
    .string()
    .refine(
      // Code units are at most twice the code points: count only a short one.
      (value) => value.length >= 2 * min || codePointsOf(value) >= min,
      refusing({
        code: "workflow.out_of_bounds",
        message: `At least ${min} character${min === 1 ? "" : "s"}.`,
        remedy: "Give it some text.",
      })
    )
    .refine(
      // Code units bound code points from above: count only a long one.
      (value) => value.length <= max || codePointsOf(value) <= max,
      refusing({
        code: "workflow.out_of_bounds",
        message: `At most ${max} characters.`,
        remedy: "Shorten it to the length the message gives.",
      })
    );

/** Entries of an object at most `max`. */
const entriesAtMost = (max: number) =>
  refusing({
    code: "workflow.out_of_bounds",
    message: `At most ${max} entries.`,
    remedy: "Keep it to the number of entries the message gives.",
  });

/** The names no key an expression reads may take. */
const prototypeNames: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** A `KnownError` code, as `KnownError` takes one. */
const errorCode = text({ max: knownErrorCodeMaxLength }).refine(
  matching(knownErrorCodePattern.source),
  refusing({
    code: "workflow.invalid_name",
    message: "Not an error code.",
    remedy:
      "Write two or more dotted lower-case segments, e.g. `invoice.rejected`.",
  })
);

/** A label, renamed freely. */
const title = text({ min: 1, max: formatLimits.titleLength });

/** A binding's alias, as a step names it. */
const alias = z.string().refine(
  matching(resourceAliasPattern.source),
  refusing({
    code: "workflow.invalid_alias",
    message: "Not a binding's alias.",
    remedy: "Start with a letter, then letters, digits and `_` only.",
  })
);

/** What the format's rules say of an App function's ID or path. */
const invalidFunction: Rule = {
  code: "workflow.invalid_name",
  message: "Not an App function's ID and path.",
  remedy:
    'Name the function by the ID its App\'s definition gives it, with its path as the App names it, e.g. `{ "fn_1": "notes.create" }`.',
};

/** A function's stable ID, as an App's definition gives it. */
const functionId = z
  .string()
  .refine(
    matching(stableIdPattern.source, prototypeNames),
    refusing(invalidFunction)
  );

const isDuration = matching(durationPattern);

const duration = z.string().refine(
  (value): value is Duration => isDuration(value),
  refusing({
    code: "workflow.invalid_duration",
    message: "Not a duration.",
    remedy:
      "Write a whole count and a unit (second, minute, hour, day or week), e.g. `30 minutes`.",
  })
);

/**
 * A type a run's inbox takes; whether the binding's contract admits it
 * is publication's to check.
 */
const eventType = text({ max: sealedBuildLimits.eventTypeLength }).refine(
  matching(eventTypePattern),
  refusing({
    code: "workflow.invalid_event_type",
    message: "Not an event type.",
    remedy:
      "Name a type the binding's contract admits, on one line, with no space before or after it, e.g. `invoice.approved`.",
  })
);

/** Never a name an expression can't read: `state.<key>` reads every key. */
const stateKey = z.string().refine(
  matching(workflowStateKeyPattern.source, prototypeNames),
  refusing({
    code: "workflow.invalid_state_key",
    message: "Not a key of the workflow's state.",
    remedy:
      "Start with a letter, then letters, digits and `_` only, e.g. `lastSeen`; never `constructor` or `prototype`.",
  })
);

const expression = z.strictObject({
  $expr: text({ min: 1, max: formatLimits.expressionLength }),
});

/** JSON's scalars: what isn't a list or an object. */
const scalar = z.union([z.null(), z.boolean(), z.number(), z.string()]);

/**
 * JSON in which any part may be an expression; an object with `$expr` is
 * always one, so no literal object holds that key. Its lists and objects
 * are as large as a sealed call's template takes one.
 */
const value: z.ZodType<Value> = z.lazy(() =>
  z.union([
    scalar,
    z.array(value).max(sealedBuildLimits.templateItems),
    // Check key count and `$expr` before reading the members.
    z
      .transform((input: unknown, context) => {
        if (!isPlainObject(input)) {
          return input;
        }
        let failed = false;
        if (Object.keys(input).length > sealedBuildLimits.templateItems) {
          failed = true;
          context.addIssue({
            code: "custom",
            ...entriesAtMost(sealedBuildLimits.templateItems),
          });
        }
        if (Object.hasOwn(input, "$expr")) {
          const issues =
            expression.safeParse(input, { reportInput: true }).error?.issues ??
            [];
          for (const issue of issues) {
            failed = true;
            context.addIssue({ ...issue });
          }
        }
        return failed ? z.NEVER : input;
      })
      .pipe(z.record(text({ max: sealedBuildLimits.templateKeyLength }), value))
      .nonoptional(),
  ])
);

/**
 * A value's schema, in the SDK descriptor's compact form, as `v` declares
 * it: what check.ts reads with `descriptorFromCompact`.
 */
const descriptor = compactDescriptorZod;

/**
 * Plain JSON, as a raise's details are: never an object with `$expr`, which
 * would read as an expression where no expression is.
 */
const details = z
  .transform((input: unknown, context) => {
    let failed = false;
    const pending: { readonly held: unknown; readonly path: PropertyKey[] }[] =
      [{ held: input, path: [] }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { held, path } = next;
      if (typeof held !== "object" || held === null) {
        continue;
      }
      if (!Array.isArray(held) && Object.hasOwn(held, "$expr")) {
        failed = true;
        context.addIssue({
          code: "custom",
          path: [...path, "$expr"],
          ...refusing({
            code: "workflow.not_allowed",
            message:
              "A raise's details are plain JSON, never an expression: `$expr` is no key of theirs.",
            remedy:
              "Rename the key, or say what the expression gives in the message.",
          }),
        });
      }
      for (const [key, item] of Object.entries(held)) {
        pending.push({ held: item, path: [...path, key] });
      }
    }
    return failed ? z.NEVER : input;
  })
  .pipe(z.json());

/**
 * What a step keeps in its workflow's state: only a `call` or a `generate`
 * step has one (`stateStepTypes`); every other's is refused as such.
 */
const stateWrites = z
  .record(stateKey, value)
  .refine(
    (state) => Object.keys(state).length <= formatLimits.stateKeys,
    entriesAtMost(formatLimits.stateKeys)
  )
  .meta({ description: stateDescription });

/** `state` on a step that keeps none. */
const keepsNoState = z
  .custom<never>(
    () => false,
    refusing({
      code: "workflow.state_not_allowed",
      message: `Only a ${stateStepTypes.map((type) => `\`${type}\``).join(" or ")} step keeps state: no other records a result of its own to write it with.`,
      remedy:
        "Move `state` to the `call` or `generate` step whose result it keeps.",
    })
  )
  .optional();

/** What every step has. */
const stepBase = z.strictObject({
  id: text({ max: formatLimits.idLength })
    .refine(
      matching(stepIdPattern),
      refusing({
        code: "workflow.invalid_id",
        message: "Not a step ID.",
        remedy:
          "Write an identifier of letters and digits, starting with a lower-case letter, e.g. `sendInvoice`.",
      })
    )
    .refine(
      (id) => !reservedStepIds.has(id),
      refusing({
        code: "workflow.reserved_id",
        message:
          "A step can't take this ID: it is a JavaScript reserved word, or a name the workflow's code reads already (`args`, `params`, `run`, `state`, `inbox`, `error`, `item`, `current`, `output`, `ctx`).",
        remedy: "Choose another ID, e.g. `sendInvoice`.",
      })
    ),
  title: title.optional(),
  if: expression.optional(),
  state: keepsNoState,
});

/** The keys that name what a `call` step calls. */
const callTargets = [
  "connection",
  "files",
  "brain",
  "app",
  "teammate",
  "action",
  "function",
  "into",
  "from",
] as const;
type CallTarget = (typeof callTargets)[number];

/**
 * What a call may call, each by the keys it has and those it may add, and
 * the actions it takes where they are a fixed list: a connection's action
 * (which alone keeps a file `into` or attaches files `from` a files
 * binding), an action on the run's files, an action on the Brain, an
 * App's function, or what a Soul is asked.
 */
const callMembers: readonly {
  readonly has: readonly CallTarget[];
  readonly may: readonly CallTarget[];
  readonly actions?: readonly string[];
}[] = [
  { has: ["connection", "action"], may: ["into", "from"] },
  { has: ["files", "action"], may: [], actions: filesActions },
  { has: ["brain", "action"], may: [], actions: brainActions },
  { has: ["app", "function"], may: [] },
  { has: ["teammate", "action"], may: [], actions: teammateActions },
];

const callFields = stepBase.extend({
  type: z.literal("call"),
  connection: alias.optional(),
  files: alias.optional(),
  brain: alias.optional(),
  action: text({ max: 256 })
    .refine(
      matching(actionPattern),
      refusing({
        code: "workflow.invalid_name",
        message: "Not a connection's action.",
        remedy:
          "Name the action as its connection does: dotted names of letters, digits, `_` and `-`, e.g. `mail.send`.",
      })
    )
    .optional(),
  into: alias.optional(),
  from: alias.optional(),
  app: alias.optional(),
  teammate: alias.optional(),
  function: functionId.optional(),
  args: value.optional(),
  timeout: duration.optional(),
  state: stateWrites.optional(),
});
type CallFields = z.infer<typeof callFields>;

/** A call of the member that has `Has`, and may add `May`. */
type CallOf<Has extends CallTarget, May extends CallTarget = never> = Omit<
  CallFields,
  CallTarget
> & { readonly [Key in Has]-?: NonNullable<CallFields[Key]> } & {
  readonly [Key in May]?: CallFields[Key];
};

/**
 * A call of a connection's action, `ctx.connections.<connection>.<action>`.
 * A read whose contract answers a file (`answersFile`) may keep that file
 * as the run's own, in files binding `into`; a write whose contract
 * takes files (`takesFiles`) may attach run files, named by ID in its
 * `attachments`, from files binding `from`.
 */
export type ConnectionCallStep = CallOf<
  "connection" | "action",
  "into" | "from"
>;

/**
 * A call of a workflow's typed member: a connection's action
 * (`ctx.connections`), the run's own files (`ctx.files`), the Brain
 * (`ctx.brain`), a query or mutation of an App (`ctx.apps.<app>.<path>`,
 * `function` its stable ID, which the App's binding lists), or a draft of
 * a Soul (`ctx.teammates.<teammate>.draft`). One step
 * type for every member call: the key that names its binding says
 * which kind it is, as `ctx.<kind>.<alias>` does.
 */
export type CallStep =
  | ConnectionCallStep
  | (CallOf<"files"> & { readonly action: FilesAction })
  | (CallOf<"brain"> & { readonly action: BrainAction })
  | CallOf<"app" | "function">
  | (CallOf<"teammate"> & { readonly action: TeammateAction });

const callStep = callFields
  .superRefine((call, context) => {
    const member = callMembers.find(({ has, may }) =>
      callTargets.every(
        (key) =>
          (call[key] !== undefined) === has.includes(key) || may.includes(key)
      )
    );
    if (member === undefined) {
      context.addIssue({
        code: "custom",
        ...refusing({
          code: "workflow.call_kind",
          message:
            "A call calls one member: a connection's action, an action on the run's files, an action on the Brain, an App's function, or a Soul's draft.",
          remedy: `Give it \`connection\` and \`action\` (with \`into\` or \`from\` if it keeps or attaches files), \`files\` and one of ${filesActions.join(", ")}, \`brain\` and one of ${brainActions.join(", ")}, \`app\` and \`function\`, or \`teammate\` and ${teammateActions.join(", ")}.`,
        }),
      });
      return;
    }
    // Only an action of the format's fixed list: a member of `ctx.<kind>`.
    const { actions, has } = member;
    if (actions !== undefined && !actions.includes(call.action ?? "")) {
      context.addIssue({
        code: "custom",
        path: ["action"],
        ...refusing({
          code: "workflow.unknown_action",
          message: `A ${has[0]} call's action is one of ${actions.join(", ")}.`,
          remedy: `Name one of ${actions.join(", ")}.`,
        }),
      });
    }
  })
  // What passed the refinement above calls one member: a `CallStep`.
  .pipe(z.custom<CallStep>());

const generateStep = stepBase.extend({
  type: z.literal("generate"),
  instructions: value,
  input: value,
  returns: descriptor,
  timeout: duration.optional(),
  state: stateWrites.optional(),
});

const decideStep = stepBase.extend({
  type: z.literal("decide"),
  decision: alias,
  /**
   * Who is asked, 1 to 16 of `person:<user ID>`, `team:<team ID>` and
   * `role:<role>`: a list, any item of which may be an expression, or an
   * expression for the whole list. Any of them may answer.
   */
  recipients: z.union([
    expression,
    z
      .array(
        z.union([
          expression,
          z.string().refine(
            matching(recipientPattern),
            refusing({
              code: "workflow.invalid",
              message: "Not a recipient.",
              remedy:
                "Write `person:<user ID>`, `team:<team ID>` or `role:<role>`.",
            })
          ),
        ])
      )
      .min(1)
      .max(decisionLimits.recipients),
  ]),
  /** What they are asked: as the host takes one (`decisionPromptSchema`). */
  prompt: z.union([
    expression,
    text({ max: decisionLimits.promptLength }).refine(
      matching("\\S"),
      refusing({
        code: "workflow.invalid",
        message: "A blank prompt.",
        remedy: "Say what they are asked to decide.",
      })
    ),
  ]),
  /** What they decide on, as the binding's contract takes it. */
  input: value,
  /** How long it waits for an answer: until the run's own deadline if not given. */
  timeout: duration.optional(),
});

const waitFields = stepBase.extend({
  type: z.literal("wait"),
  for: duration.optional(),
  /** A deadline, in ms since the epoch. */
  until: expression.optional(),
});

/** Waits for a time span, or until a deadline (ms since the epoch). */
export type WaitStep = Omit<z.infer<typeof waitFields>, "for" | "until"> &
  ({ readonly for: Duration } | { readonly until: Expression });

const waitStep = waitFields
  .refine(
    (step) => (step.for === undefined) !== (step.until === undefined),
    refusing({
      code: "workflow.wait_kind",
      message: "A wait waits for a time span or until a deadline.",
      remedy:
        "Give it one of `for` and `until`; to wait for an event, write a `waitForEvent` step.",
    })
  )
  // What passed the refinement above waits one way: a `WaitStep`.
  .pipe(z.custom<WaitStep>());

/**
 * Which of an event source's events a wait takes (core's
 * workflows/event-waits.ts): the first whose `data` has, at JSON Pointer
 * `field` (RFC 6901, `/invoice` or `/order/id`), exactly the text, number
 * or boolean `equals` gives, worked out and recorded as the wait is
 * reached, so a replay waits for the same. Core matches it, never the
 * run's code.
 */
const eventFieldMatch = z.strictObject({
  // A JSON Pointer into the event's data, never its root.
  field: text({ min: 2, max: formatLimits.matchFieldLength }).refine(
    matching(jsonPointerPattern.source),
    refusing({
      code: "workflow.invalid",
      message: "Not a JSON Pointer into the event's data.",
      remedy: "Write a JSON Pointer of the field, e.g. `/invoice`.",
    })
  ),
  // What the run matches by (`isMatchKey`), or an expression giving it.
  equals: z.union(
    [
      expression,
      z.union([z.string(), z.number(), z.boolean()]).refine(
        isMatchKey,
        refusing({
          code: "workflow.out_of_bounds",
          message: `At most ${maxMatchKeyLength} characters as JSON, its quotes and escapes counted.`,
          remedy: "Match by a shorter value.",
        })
      ),
    ],
    {
      error:
        "Neither an expression nor text, a number or a boolean: a match takes only these.",
    }
  ),
});

const waitForEventStep = stepBase
  .extend({
    type: z.literal("waitForEvent"),
    events: alias,
    eventType: z.union([
      eventType,
      z
        .array(eventType)
        .min(1)
        .max(sealedBuildLimits.eventTypes)
        .refine(
          (types) => new Set(types).size === types.length,
          refusing({
            code: "workflow.duplicate",
            message: "It names the same type twice.",
            remedy: "Name each type once.",
          })
        ),
    ]),
    match: eventFieldMatch.optional(),
    // An event wait always ends.
    timeout: duration,
  })
  .meta({ description: waitForEventDescription });

/** Tries a failing call of the `try` list again, after a backoff. */
const retry = z.strictObject({
  /** Attempts in all, the first included. */
  attempts: z.int().min(1).max(5),
  delay: duration,
  backoff: z.enum(["constant", "linear", "exponential"]),
  /** Retries only while this holds, `error` in scope. */
  when: expression.optional(),
});

const raiseStep = stepBase.extend({
  type: z.literal("raise"),
  error: z.strictObject({
    code: errorCode,
    message: text({ min: 1, max: knownErrorMessageMaxLength }),
    details: details.optional(),
  }),
});

const endStep = stepBase.extend({
  type: z.literal("end"),
  /** What the run ends with, of `returns`' shape: only with `returns`. */
  result: value.optional(),
});

const valueStep = stepBase.extend({
  type: z.literal("value"),
  value,
});

// The kinds whose steps hold lists of steps: each list read through a
// getter, as it refers to the steps it is part of.

const forEachStep = stepBase.extend({
  type: z.literal("forEach"),
  /** A list of items. */
  items: expression,
  /** Goes on to each next item only while this holds. */
  while: expression.optional(),
  collect: value.optional(),
  get do(): z.ZodArray<z.ZodPipe<typeof knownType, typeof step>> {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps;
  },
});
// Registered as it is, not cloned by `.meta()`, which would ask its type
// before its steps' is known.
z.globalRegistry.add(forEachStep, {
  // Read only once it is (an editor): its text formats numbers, whose
  // first formatting loads the locale's data.
  get description() {
    return forEachDescription();
  },
});

const repeatStep = stepBase.extend({
  type: z.literal("repeat"),
  initial: value.optional(),
  get do(): z.ZodArray<z.ZodPipe<typeof knownType, typeof step>> {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps;
  },
  until: expression,
  next: value.optional(),
  collect: value.optional(),
});
z.globalRegistry.add(repeatStep, {
  get description() {
    return repeatDescription();
  },
});

const ifStep = stepBase.extend({
  type: z.literal("if"),
  /**
   * Names the way its `then` is, and makes it a choice between named paths:
   * an `else` that holds only another such step, with no `if` of its own,
   * goes on with the same choice. A label: it changes nothing of the run.
   */
  case: title.optional(),
  condition: expression,
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  get then(): z.ZodArray<z.ZodPipe<typeof knownType, typeof step>> {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps;
  },
  get else(): z.ZodOptional<
    z.ZodArray<z.ZodPipe<typeof knownType, typeof step>>
  > {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps.optional();
  },
});

/**
 * A try's catch: takes a failure of its `code` (a `KnownError` code: the
 * platform's, such as `connect.rate_limited`, or one the workflow
 * raises), any when it names none, and only while its `when` holds.
 */
const tryCatch = z.strictObject({
  code: errorCode.optional(),
  /** Takes only while this holds, `error` in scope. */
  when: expression.optional(),
  retry: retry.optional(),
  get do(): z.ZodOptional<
    z.ZodArray<z.ZodPipe<typeof knownType, typeof step>>
  > {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps.optional();
  },
});

const tryStep = stepBase.extend({
  type: z.literal("try"),
  get try(): z.ZodArray<z.ZodPipe<typeof knownType, typeof step>> {
    // oxlint-disable-next-line no-use-before-define -- a list of steps holds steps
    return steps;
  },
  catch: tryCatch,
});

/** The step kinds of workflow/1: one list of steps' paths each. */
const stepTypes: readonly string[] = Object.keys(stepListPaths);

/** A step's `type`: one of the format's, before it is read as that kind. */
const stepType = z.string().refine(
  (type) => stepTypes.includes(type),
  refusing({
    code: "workflow.unknown_step_type",
    message: "Not a kind of step.",
    remedy: `Use one of: ${stepTypes.join(", ")}.`,
  })
);

// Validates `type` in place without rebuilding the object (`z.looseObject`
// strips own `__proto__` keys before `step`'s `z.strictObject` can reject them).
// Using `z.transform` lets `z.toJSONSchema(..., { io: "input" })` emit `step`'s
// real discriminated-union shape instead of `{}`.
const knownType = z.transform((input: unknown, context) => {
  if (!isPlainObject(input)) {
    context.addIssue({ code: "invalid_type", expected: "object", input });
    return z.NEVER;
  }
  const issues =
    stepType.safeParse(input.type, { reportInput: true }).error?.issues ?? [];
  for (const issue of issues) {
    context.addIssue({ ...issue, path: ["type", ...issue.path] });
  }
  return issues.length > 0 ? z.NEVER : input;
});

const step = z.discriminatedUnion("type", [
  callStep,
  generateStep,
  decideStep,
  forEachStep,
  repeatStep,
  waitStep,
  waitForEventStep,
  ifStep,
  tryStep,
  raiseStep,
  endStep,
  valueStep,
]);

const steps = z.array(knownType.pipe(step)).max(formatLimits.steps);

/** A binding: a contract of the host's catalog, and its label. */
const binding = z.strictObject({
  contract: text({ min: 1, max: 256 }).refine(
    (contract) => !contract.startsWith("local:"),
    refusing({
      code: "workflow.invalid_contract",
      message: "Not a contract of the catalog.",
      remedy:
        "Name a contract of the catalog, e.g. `grasp/approval`; never `local:`.",
    })
  ),
  /** What it is called where people see it: a label, renamed freely. */
  title: title.optional(),
});

/**
 * An App whose functions the workflow calls: by the App's ID, each
 * function by its stable ID with its path as a hint.
 */
const appBinding = z.strictObject({
  app: text({ min: 1, max: identifierMaxLength }),
  functions: z
    .record(
      functionId,
      text({ max: functionPathMaxLength }).refine(
        matching(functionPathPattern),
        refusing(invalidFunction)
      )
    )
    .refine((functions) => Object.keys(functions).length > 0, {
      message: "At least one function.",
      params: {
        code: "workflow.out_of_bounds",
        message: "At least one function.",
        remedy: "List the functions the workflow calls.",
      } satisfies Rule,
    })
    .refine(
      (functions) => Object.keys(functions).length <= formatLimits.bindings,
      entriesAtMost(formatLimits.bindings)
    ),
  /** What it is called where people see it: a label, renamed freely. */
  title: title.optional(),
});

/** A Soul the workflow asks for a draft, by its ID. */
const teammateBinding = z.strictObject({
  teammate: z.string().refine(
    (id) => teammateIdSchema.safeParse(id).success,
    refusing({
      code: "workflow.invalid_name",
      message: "Not a Soul's ID.",
      remedy: "Name the Soul by its ID, `tm_` and what follows.",
    })
  ),
});

/** Bindings of one kind, by alias. */
const byAlias = <Item extends z.ZodType>(held: Item) =>
  z
    .record(alias, held)
    .refine(
      (bindings) => Object.keys(bindings).length <= formatLimits.bindings,
      entriesAtMost(formatLimits.bindings)
    )
    .optional();

/**
 * A parameter: sensitive unless `sensitive: false` (format.ts, `Param`).
 * One that isn't sensitive has a default; a sensitive one's default, which
 * would put its value in the document, check.ts refuses as sensitive.
 */
const param = z
  .strictObject({
    label: text({ min: 1, max: 200 }),
    type: descriptor,
    sensitive: z.boolean().optional(),
  })
  .refine(
    (declared) =>
      declared.sensitive !== false || Object.hasOwn(declared.type, "default"),
    {
      path: ["type"],
      ...refusing({
        code: "workflow.missing_property",
        message: "`default` is missing.",
        remedy: "Add `default`.",
      }),
    }
  );

/** A workflow in workflow/1. */
export const workflowSchema = z
  .strictObject({
    /** Exactly this format's URL: a document of another is never read as one. */
    $schema: z
      .string()
      .refine(
        (marker): marker is typeof workflowSchemaUrl =>
          marker === workflowSchemaUrl,
        refusing({
          code: "workflow.version",
          message: "Not a workflow/1 document.",
          remedy: `Set \`$schema\` to "${workflowSchemaUrl}".`,
        })
      )
      .meta({ const: workflowSchemaUrl }),
    /** What starts a run: an object of no fields when not given. */
    args: descriptor.optional(),
    /** What a run ends with: null when not given. */
    returns: descriptor.optional(),
    /** What it ends with, of `returns`' shape: only with `returns`. */
    result: value.optional(),
    params: z
      .record(
        z.string().refine(
          matching(paramNamePattern),
          refusing({
            code: "workflow.invalid_name",
            message: "Not a parameter's name.",
            remedy:
              "Start with a lower-case letter, then letters and digits only, e.g. `apiKey`.",
          })
        ),
        param
      )
      .refine(
        (params) => Object.keys(params).length <= formatLimits.params,
        entriesAtMost(formatLimits.params)
      )
      .optional(),
    /** What a workflow may reach, each kind by alias (`bindingKinds`). */
    bindings: z
      .strictObject({
        model: binding.optional(),
        apps: byAlias(appBinding),
        teammates: byAlias(teammateBinding),
        connectors: byAlias(binding),
        decisions: byAlias(binding),
        events: byAlias(binding),
        files: byAlias(binding),
        brain: byAlias(binding),
      })
      .optional(),
    /**
     * What it keeps between its runs: each key's schema, as `args`'. A
     * step writes only these keys, each value of its key's schema.
     */
    state: z
      .record(stateKey, descriptor)
      .refine(
        (state) => Object.keys(state).length <= formatLimits.stateKeys,
        entriesAtMost(formatLimits.stateKeys)
      )
      .meta({ description: stateDeclarationDescription })
      .optional(),
    steps,
  })
  // What it returns, and its value: both, or neither.
  .superRefine((document, context) => {
    const [given, missing] =
      document.result === undefined
        ? ["returns", "result"]
        : ["result", "returns"];
    if (Object.hasOwn(document, given) && !Object.hasOwn(document, missing)) {
      context.addIssue({
        code: "custom",
        ...refusing({
          code: "workflow.missing_property",
          message: `\`${missing}\` is missing: a workflow declares what it returns and its result together.`,
          remedy: `Add \`${missing}\`, or leave out \`${given}\`.`,
        }),
      });
    }
  })
  .meta({
    title: "Grasp workflow definition",
    description:
      "A workflow's definition, workflow/1: its args, returns, parameters, bindings, state and steps. This schema says the shape, for editors and agents; Grasp's own check of a workflow stays the authority, and refuses what breaks a rule not written here (references to steps and bindings, expressions, sensitive defaults, names that collide).",
  });

// The format's types, inferred from its schemas: what a document that
// passed them is.

/**
 * An expression (`@grasp-os/runtime/check`): JavaScript a run evaluates
 * where it stands, reading `args`, `params`, `run`, `inbox`, `state`, the
 * results of the steps that ran before it by their IDs and, in a catch,
 * `error`; in a step's `state`, `output` too. As JSON, an object of that
 * one key.
 */
export type Expression = z.infer<typeof expression>;

/**
 * What a step keeps in its workflow's state, by a key the workflow
 * declares (`WorkflowDocument.state`): each value written from the step's
 * own result (`output` in its expressions) once the step succeeded, and
 * read by every later run as `state.<key>`. A step its `if` skips writes
 * nothing. A test run reads the workflow's state but doesn't change it:
 * the host skips the write.
 */
export type StateWrites = z.infer<typeof stateWrites>;

/**
 * Asks the workflow's model (`bindings.model`) for an answer of
 * `returns`' shape: `ctx.ai.generate`.
 */
export type GenerateStep = z.infer<typeof generateStep>;

/**
 * Asks people to decide, through decision binding `decision`, and
 * waits for the answer: `ctx.decisions.<decision>.ask`. Its result is
 * `{ timedOut: false, approved, by, payload }`, or `{ timedOut: true }`
 * when nobody answered within `timeout`. A timeout never means approval.
 */
export type DecideStep = z.infer<typeof decideStep>;

/**
 * Runs `do` for each of `items`, one item at a time, in order: `item` is
 * in scope in its steps and in `while`. Optional `collect` reads the item
 * and its steps' results after `do` and gives the loop an ordered list.
 *
 * Every item visited counts toward the run's loop limit, even if none
 * of its steps run. Steps have their own ceiling (forEachDescription).
 */
export type ForEachStep = z.infer<typeof forEachStep>;

export type RepeatStep = z.infer<typeof repeatStep>;

/** Which of an event source's events a wait takes (`eventFieldMatch`). */
export type EventFieldMatch = z.infer<typeof eventFieldMatch>;

/**
 * Waits for an event sent to the run through event binding `events`,
 * of `eventType` or any of a list of types, each one its contract admits:
 * `ctx.events.<events>.waitFor`. With `match`, only one of the events an
 * event source sends (a webhook) or a connection reports whose data has,
 * at `match.field`, the value `match.equals` gives. Its result is the
 * first such event (once the run started, or while it waited), as the
 * host minted it, or `{ timedOut: true }` when none came within its
 * timeout. A timeout is an outcome a later step reads (`<id>.timedOut`),
 * never a failure; the event's data is `<id>.event.data`.
 *
 * Any failure of an event wait fails the run, and no `try` catches it:
 * its permission revoked (`workflow.event_denied`), the run's person no
 * longer active (`permission.person_inactive`), or a test run's wait
 * limit (`workflow.candidate_wait_limit`). The host checks the permission
 * again on every replay, so a catch would let a replay after a revocation
 * take a path the run never took.
 */
export type WaitForEventStep = z.infer<typeof waitForEventStep>;

/** Runs `then` when `condition` holds, `else` otherwise. */
export type IfStep = z.infer<typeof ifStep>;

/** Tries a failing call of the `try` list again, after a backoff. */
export type Retry = z.infer<typeof retry>;

/**
 * Runs `try`; a failure there its catch takes runs `catch.do` instead
 * (`tryCatch`).
 */
export type TryStep = z.infer<typeof tryStep>;

/**
 * Fails the run with the workflow's own `KnownError`, which a catch may
 * take: its `code` in a namespace of the workflow's own
 * (`invoice.rejected`), never one of the platform's.
 */
export type RaiseStep = z.infer<typeof raiseStep>;

/**
 * Ends the run where it stands, as completed, with `result`: what the
 * workflow's own `result` is to a run that reaches its last step, held to
 * the same `returns`. No `try` around it takes it: nothing failed.
 */
export type EndStep = z.infer<typeof endStep>;

/**
 * Prepares a value the steps after it read by its ID, as a call's result:
 * a calculation, joined text, a fallback. It calls nothing and is no
 * step of the run's: a replay works it out again from the same data.
 */
export type ValueStep = z.infer<typeof valueStep>;

export type Step = z.infer<typeof step>;

/**
 * A parameter: a value people set without touching the workflow, of
 * `type`, as `v` declares it (`{ "kind": "money", "default": … }`).
 *
 * Sensitive unless it says `sensitive: false`, so a parameter nobody
 * thought about (an API key, say) is never shown, logged or handed to the
 * run's code. A sensitive parameter carries no value in the document,
 * which drafts, exports and reviews show: its value is set where parameter
 * values are kept, so its type has no `default`. A parameter that isn't
 * sensitive always has one.
 */
export type Param = z.infer<typeof param>;

/** A binding: the contract an admin approves, and its label. */
export type Binding = z.infer<typeof binding>;

/**
 * An App whose functions the workflow calls (GRA-1663): the App by its
 * ID, and each function it calls by the stable ID the App's definition
 * gives it, with the function's path as a readable hint
 * (`{ "fn_1": "notes.create" }`). The ID is what is sealed and called,
 * so a rename of the function breaks nothing; the hint only names the
 * member the generated code calls (`ctx.apps.<alias>.notes.create`), and
 * saving the draft names it afresh from the App's current version. No
 * contract: the workflow's own grant on each function, an admin's, is
 * what lets a run call it, decided as each call is made, never a catalog
 * binding.
 */
export type AppBinding = z.infer<typeof appBinding>;

/**
 * A Soul the workflow asks for a draft: by its ID alone, so a rename breaks
 * nothing. No contract and no grant: any colleague may give a Soul work,
 * and a run gives it as the person it acts for, decided as each call is
 * made (core's workflows/teammate-calls.ts).
 */
export type TeammateBinding = z.infer<typeof teammateBinding>;

/** What a workflow may reach, each kind by alias (`BindingKind`). */
export type Bindings = NonNullable<WorkflowDocument["bindings"]>;

/** A workflow in workflow/1. */
export type WorkflowDocument = z.infer<typeof workflowSchema>;
