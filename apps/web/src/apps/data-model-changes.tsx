import type { DefinitionOperation } from "@grasp-os/runtime/definition";
import type {
  DataModel,
  DataModelChange,
  DraftDataModel,
  DataModelField,
  DefinitionPlan,
  PlanField,
} from "@grasp-os/shared/data-model";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { DatePicker } from "@grasp-os/ui/components/date-picker";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArchiveIcon,
  Icon,
  LockIcon,
  PlusIcon,
  TriangleAlertIcon as AlertIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { formatUtcDay, valueText } from "../format.ts";
import { typedNumber } from "../workflows/typed-number.ts";

// A change of an App's data model from its Data view: what publishing it
// would do to the records the App holds is asked of core first (a preview,
// which saves nothing), and said in plain words before it is made when it
// removes something, changes who reaches the records, or needs a value
// for the records a field would check; a change that only adds is made at
// once. Core's own problem, for a change the definition can't take, is
// said as core says it.

/** An operation on the definition, as the Data view makes them. */
export type ModelOperation = DefinitionOperation;

/** A change of the model: one operation, or a few made as one (a field renamed and retyped). */
export type ModelChange = ModelOperation | readonly ModelOperation[];

/** A change's operations, in order. */
const operationsOf = (change: ModelChange): readonly ModelOperation[] =>
  "op" in change ? [change] : change;

/** One thing publishing does, in words, with what kind of thing it is. */
interface PlanLine {
  key: string;
  tone: "added" | "kept" | "access" | "needs";
  text: string;
  /** For a check without an answer: the field a value is asked for. */
  asks?: PlanField;
}

const lineOf = (
  key: string,
  tone: PlanLine["tone"],
  text: string,
  asks?: PlanField
): PlanLine => ({ key, tone, text, ...(asks === undefined ? {} : { asks }) });

/** A check of the plan's: its field, and what its records may hold. */
type PlanCheck = DefinitionPlan["checks"][number];

/**
 * That the records of a check's field need a value: those that lack it,
 * hold null in it, or either.
 */
const needsValue = ({ table, field, absent, nulls }: PlanCheck) => {
  if (absent && nulls) {
    return msg`Records in ${table} that lack ${field} or hold null in it need a value before this can be published.`;
  }
  return nulls
    ? msg`Records in ${table} that hold null in ${field} need a value before this can be published.`
    : msg`Records in ${table} that lack ${field} need a value before this can be published.`;
};

/** A date's answer as its day; as it is where it says none, such as null. */
const dayText = (answer: unknown): string =>
  typeof answer === "number" && !Number.isNaN(new Date(answer).getTime())
    ? formatUtcDay(answer)
    : valueText(answer);

/**
 * The value the records of a check's field get: those that lack it, hold
 * null in it, or either.
 */
const getsValue = ({
  table,
  field,
  date,
  answer,
  absent,
  nulls,
}: PlanCheck) => {
  const value = date ? dayText(answer) : valueText(answer);
  if (absent && nulls) {
    return msg`Records in ${table} that lack ${field} or hold null in it get “${value}”.`;
  }
  return nulls
    ? msg`Records in ${table} that hold null in ${field} get “${value}”.`
    : msg`Records in ${table} that lack ${field} get “${value}”.`;
};

/** What `plan` does, line by line, in the page's language. */
export const planLines = (plan: DefinitionPlan, i18n: I18n): PlanLine[] => [
  ...plan.addedTables.map((table) =>
    lineOf(`table:${table}`, "added", i18n._(msg`Adds the table ${table}.`))
  ),
  ...plan.renamedTables.map(({ from, to }) =>
    lineOf(
      `renamed:${from}`,
      "kept",
      i18n._(msg`Renames the table ${from} to ${to}; its records go with it.`)
    )
  ),
  ...plan.renamedFields.map(({ table, from, to }) =>
    lineOf(
      `renamed:${table}.${from}`,
      "kept",
      i18n._(msg`The values of ${from} in ${table} move to ${to}.`)
    )
  ),
  ...plan.addedFields.map(({ table, field }) =>
    lineOf(
      `field:${table}.${field}`,
      "added",
      i18n._(msg`Adds ${field} to ${table}.`)
    )
  ),
  ...plan.widenedFields.map(({ table, field }) =>
    lineOf(
      `widened:${table}.${field}`,
      "added",
      i18n._(
        msg`Lets ${field} in ${table} hold more. Every record already fits.`
      )
    )
  ),
  ...plan.checks.map((check) => {
    const { table, field } = check;
    if (!check.answered) {
      return lineOf(
        `check:${table}.${field}`,
        "needs",
        i18n._(needsValue(check)),
        { table, field }
      );
    }
    return lineOf(`check:${table}.${field}`, "added", i18n._(getsValue(check)));
  }),
  ...plan.keptTables.map((table) =>
    lineOf(
      `kept:${table}`,
      "kept",
      i18n._(
        msg`Keeps the records of ${table}, though nothing reads them any more.`
      )
    )
  ),
  ...plan.keptFields.map(({ table, field }) =>
    lineOf(
      `kept:${table}.${field}`,
      "kept",
      i18n._(
        msg`Keeps the values of ${field} in ${table}, though nothing reads them any more.`
      )
    )
  ),
  ...plan.accessChanges.map((table) =>
    lineOf(
      `access:${table}`,
      "access",
      i18n._(msg`Changes who can see and change the records of ${table}.`)
    )
  ),
  ...plan.sensitiveTables.map((table) =>
    lineOf(
      `sensitive:${table}`,
      "access",
      i18n._(
        msg`Makes ${table} sensitive: its history keeps no values, and every read is recorded.`
      )
    )
  ),
  ...plan.refused.map(({ table, field }) =>
    lineOf(
      `refused:${table}.${field ?? ""}`,
      "needs",
      field === undefined
        ? i18n._(
            msg`${table} needs a change in code before this can be published.`
          )
        : i18n._(
            msg`${field} in ${table} needs a change in code before this can be published.`
          )
    )
  ),
];

const toneIcons: Record<PlanLine["tone"], IconData> = {
  added: PlusIcon,
  kept: ArchiveIcon,
  access: LockIcon,
  needs: AlertIcon,
};

/**
 * What publishing does, line by line; a value asked for has its way to
 * give one (`onAnswer`).
 */
export const PlanList = ({
  lines,
  onAnswer,
}: {
  lines: PlanLine[];
  onAnswer?: (field: PlanField) => void;
}) => (
  <ItemGroup>
    {lines.map(({ key, tone, text, asks }) => (
      <Item key={key} size="xs">
        <ItemMedia>
          <Icon icon={toneIcons[tone]} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{text}</ItemTitle>
        </ItemContent>
        {asks === undefined || onAnswer === undefined ? null : (
          <ItemActions>
            <Button
              onClick={() => {
                onAnswer(asks);
              }}
              size="xs"
              variant="outline"
            >
              <Trans>Give a value</Trans>
            </Button>
          </ItemActions>
        )}
      </Item>
    ))}
  </ItemGroup>
);

/** The field `field` names in `model`. */
const fieldIn = (
  model: DataModel,
  { table, field }: PlanField
): DataModelField | undefined =>
  model.tables
    .find(({ name }) => name === table)
    ?.fields.find(({ name }) => name === field);

/** A value the records lacking a field get, as an operation takes it. */
type Answer = NonNullable<
  Extract<ModelOperation, { op: "addField" }>["answer"]
>;

/** The value an answer's text, typed in `locale`, stands for, as `field` holds it; undefined while it reads as none. */
const answerOf = (
  field: DataModelField,
  text: string,
  locale: string
): Answer | undefined => {
  const { kind } = field.type;
  if (kind === "number") {
    return typedNumber(text, locale);
  }
  if (kind === "boolean") {
    return text === "true";
  }
  if (kind === "date") {
    const time = Date.parse(text);
    return Number.isNaN(time) ? undefined : time;
  }
  return text === "" ? undefined : text;
};

/** Whether a field of this kind takes a value typed here; others only in code. */
const answerable = (field: DataModelField): boolean =>
  ["text", "email", "number", "boolean", "date", "choice"].includes(
    field.type.kind
  );

/** The value records lacking `field` get, as a person gives it. */
const AnswerInput = ({
  field,
  value,
  onChange,
}: {
  field: DataModelField;
  value: string;
  onChange: (value: string) => void;
}) => {
  const { t } = useLingui();
  const { name } = field;
  const label = t`Value for ${name}`;
  if (field.type.kind === "boolean") {
    return (
      <Field orientation="horizontal">
        <FieldLabel>{field.name}</FieldLabel>
        <Switch
          checked={value === "true"}
          onCheckedChange={(checked) => {
            onChange(checked ? "true" : "false");
          }}
        />
      </Field>
    );
  }
  if (field.type.kind === "choice") {
    return (
      <Select
        items={field.type.values}
        onValueChange={(next) => {
          if (next !== null) {
            onChange(next);
          }
        }}
        value={value === "" ? null : value}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder={t`Pick one`} />
        </SelectTrigger>
        <SelectContent />
      </Select>
    );
  }
  if (field.type.kind === "date") {
    return (
      <DatePicker
        aria-label={label}
        onValueChange={(next: unknown) => {
          onChange(typeof next === "string" ? next : "");
        }}
        value={value === "" ? null : value}
      />
    );
  }
  return (
    <Input
      aria-label={label}
      inputMode={field.type.kind === "number" ? "decimal" : undefined}
      onValueChange={onChange}
      value={value}
    />
  );
};

/** A change reviewed before it is made: its operation, what it does, and the values it asks for. */
interface Review {
  change: ModelChange;
  /** What this change alone does. */
  plan: DefinitionPlan;
  /** The field it would leave unanswered, as the model after it has it. */
  asks: DataModelField | undefined;
  /** The draft's revision it was previewed over. */
  revision: number;
  /** Whether the draft moved on while it was open: its plan is a new one. */
  moved: boolean;
  /** Whether it removes something, which can't be put back here. */
  removes: boolean;
  /** Hears whether it was made, or the review closed without it. */
  settle: (made: boolean) => void;
}

/** The field an operation adds or changes, which a value answers for. */
const targetOfOne = (operation: ModelOperation): PlanField | undefined => {
  if (operation.op === "addField") {
    return { table: operation.table, field: operation.name };
  }
  if (operation.op === "changeField") {
    return { table: operation.table, field: operation.field };
  }
  return undefined;
};

/** The field a change adds or changes last, which a value answers for. */
const targetOf = (change: ModelChange): PlanField | undefined =>
  operationsOf(change)
    .map(targetOfOne)
    .findLast((target) => target !== undefined);

/** `change` with `answer` given to the operation that adds or changes its field. */
const answered = (change: ModelChange, answer: Answer): ModelChange => {
  const operations = operationsOf(change).map((operation) =>
    operation.op === "addField" || operation.op === "changeField"
      ? { ...operation, answer }
      : operation
  );
  return operations.length === 1 && !Array.isArray(change)
    ? (operations[0] ?? change)
    : operations;
};

const removals: ReadonlySet<string> = new Set([
  "removeTable",
  "removeField",
  "removeIndex",
  "removeSearchIndex",
]);

/** Kinds of change shown before they are made, even with nothing asked. */
const reviewed: ReadonlySet<string> = new Set([
  ...removals,
  "changeField",
  "setAccess",
]);

/** Why a reviewed change wasn't made: core's problem, or the draft moved on first. */
const ReviewNotice = ({
  failure,
  moved,
}: {
  failure: string | undefined;
  moved: boolean;
}) => {
  if (failure !== undefined) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{failure}</AlertTitle>
      </Alert>
    );
  }
  return moved ? (
    <Alert variant="warning">
      <AlertTitle>
        <Trans>
          The App changed in the meantime. Check again what this does.
        </Trans>
      </AlertTitle>
    </Alert>
  ) : null;
};

/** A change's review: what it does, the value it needs, and making it. */
const ReviewDialog = ({
  review,
  busy,
  failure,
  onApply,
  onClose,
}: {
  review: Review | undefined;
  busy: boolean;
  failure: string | undefined;
  onApply: (change: ModelChange) => Promise<void>;
  onClose: () => void;
}) => {
  const { i18n } = useLingui();
  const formId = useId();
  const [text, setText] = useState("");
  const asks = review?.asks;
  const missing = asks?.name ?? "";
  const answer =
    asks === undefined ? undefined : answerOf(asks, text, i18n.locale);
  const waiting = asks !== undefined && answer === undefined;
  const lines =
    review === undefined
      ? []
      : planLines(review.plan, i18n).filter(
          // A value asked for here is asked below, not as a line.
          ({ asks: asked }) =>
            asked === undefined ||
            asked.table !== targetOf(review.change)?.table ||
            asked.field !== asks?.name
        );
  const submit = (): void => {
    if (review === undefined || waiting) {
      return;
    }
    void onApply(
      answer === undefined ? review.change : answered(review.change, answer)
    );
  };
  const table = review === undefined ? "" : targetOf(review.change)?.table;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open={review !== undefined}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Before you make this change</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {lines.length === 0 && asks === undefined ? (
              <Text>
                <Trans>It changes no record the App holds.</Trans>
              </Text>
            ) : (
              <PlanList lines={lines} />
            )}
            {asks === undefined ? null : (
              <Field>
                <FieldLabel>
                  <Trans>
                    {table} already holds records. What should the ones without{" "}
                    {missing} get?
                  </Trans>
                </FieldLabel>
                {answerable(asks) ? (
                  <AnswerInput field={asks} onChange={setText} value={text} />
                ) : (
                  <Text color="muted">
                    <Trans>
                      A field of this kind can&apos;t be given a value here.
                      Make it optional, or ask in the chat for a change in code.
                    </Trans>
                  </Text>
                )}
              </Field>
            )}
            <ReviewNotice failure={failure} moved={review?.moved ?? false} />
          </Form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            <Trans>Cancel</Trans>
          </DialogClose>
          <Button
            disabled={busy || waiting}
            form={formId}
            type="submit"
            variant={review?.removes === true ? "destructive" : "default"}
          >
            {review?.removes === true ? (
              <Trans>Remove</Trans>
            ) : (
              <Trans>Make the change</Trans>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The model a change left, and the draft's revision with it. */
type MadeModel = Omit<DraftDataModel, "uses"> & { revision: number };

/**
 * Making changes of the model of the App's draft of `app`, over
 * `revision`, the one the page read, or the one its own last change left
 * if the page hasn't read that yet (core refuses one the draft moved
 * past): previewed first, reviewed in a dialog where they remove, retype,
 * change access or need a value (`dialog`), again if the draft moved on
 * meanwhile, and once made, `onMade` with the model after.
 */
export const useModelChanges = ({
  app,
  revision,
  onMade,
}: {
  app: string;
  revision: number;
  onMade: (made: MadeModel) => void;
}) => {
  const action = useCoreAction();
  const [problem, setProblem] = useState<string>();
  const [review, setReview] = useState<Review>();
  // The page reads the draft again after a change, a moment later: the
  // next change goes over the revision this one left, not the one before.
  const [left, setLeft] = useState(revision);
  const over = Math.max(revision, left);
  const define = async (
    change: ModelChange,
    preview: boolean
  ): Promise<DataModelChange | undefined> =>
    await action.run(
      async (session) => await session.apps.define(app, over, change, preview)
    );
  /** Makes `change` now, saying core's problem if it can't be made. */
  const apply = async (change: ModelChange): Promise<boolean> => {
    const made = await define(change, false);
    if (made === undefined) {
      return false;
    }
    if (!made.ok) {
      setProblem(made.problem);
      return false;
    }
    setLeft(made.revision);
    setProblem(undefined);
    review?.settle(true);
    setReview(undefined);
    onMade({ model: made.model, plan: made.plan, revision: made.revision });
    return true;
  };
  /** What `change` would do now; undefined when it can't be made, core's problem said. */
  const previewOf = async (
    change: ModelChange
  ): Promise<Omit<Review, "moved" | "settle"> | undefined> => {
    setProblem(undefined);
    const previewed = await define(change, true);
    if (previewed === undefined) {
      return undefined;
    }
    if (!previewed.ok) {
      setProblem(previewed.problem);
      return undefined;
    }
    const operations = operationsOf(change);
    const target = targetOf(change);
    // A value is asked for only where the App's records need one: the
    // plan from the version people use.
    const unanswered = previewed.plan.checks.some(
      ({ table, field, answered: given }) =>
        !given && table === target?.table && field === target.field
    );
    // A value is asked only for a field every record must hold: records
    // that leave an optional one out, or no longer fit it, keep without.
    const field =
      unanswered && target !== undefined
        ? fieldIn(previewed.model, target)
        : undefined;
    return {
      change,
      plan: previewed.change,
      asks: field?.required === true ? field : undefined,
      revision: previewed.revision,
      removes: operations.some(({ op }) => removals.has(op)),
    };
  };
  /**
   * Makes `change`, or opens its review first: answers once it's made
   * (true), or once it can't be, or its review closes without it (false),
   * so a form that asked for it finishes only when it's made.
   */
  const make = async (change: ModelChange): Promise<boolean> => {
    const preview = await previewOf(change);
    if (preview === undefined) {
      return false;
    }
    if (
      preview.asks === undefined &&
      !operationsOf(change).some(({ op }) => reviewed.has(op))
    ) {
      return await apply(change);
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setReview({ ...preview, moved: false, settle: resolve });
    return await promise;
  };
  /**
   * Makes the reviewed change as `change` has it, its value given; once
   * the draft has moved on, what it does now is shown instead.
   */
  const confirm = async (change: ModelChange): Promise<void> => {
    if (review === undefined || review.revision === over) {
      await apply(change);
      return;
    }
    const preview = await previewOf(review.change);
    if (preview !== undefined) {
      setReview({ ...preview, moved: true, settle: review.settle });
    }
  };
  const dialog = (
    <ReviewDialog
      busy={action.busy}
      failure={problem ?? action.failure}
      key={review === undefined ? "none" : JSON.stringify(review.change)}
      onApply={confirm}
      onClose={() => {
        review?.settle(false);
        setReview(undefined);
        setProblem(undefined);
      }}
      review={review}
    />
  );
  return {
    make,
    busy: action.busy,
    // What went wrong outside a review: inside one, the dialog says it.
    failure: review === undefined ? (problem ?? action.failure) : undefined,
    dialog,
  };
};
