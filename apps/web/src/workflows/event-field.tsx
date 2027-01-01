import { isRecord } from "@grasp-os/shared/json";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { eventNameOf } from "../connections/event-names.ts";
import { formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import { stepTitle } from "./canvas/step-words.ts";
import { stepRecordsOf } from "./draft-document.ts";
import { FieldHead, FieldParts } from "./field-parts.tsx";
import { eventChoices } from "./insert-action.ts";
import type { ShownData } from "./insert-data.tsx";
import { replyAddressSteps } from "./step-readers.ts";
import { ValueEditor } from "./value-editor.tsx";
import type { OnValue } from "./value-editor.tsx";

// What a step waits for, chosen from the events the draft is known to take
// (`eventChoices`): a reply to an email this workflow sent, or an event
// another system sends through a source the draft already declares. A type
// is never typed, as one its source doesn't send would wait for nothing;
// Grasp adds other sources in the chat, where it reads the catalog. A reply
// is heard at the run's own address alone, so it says which email gives
// that address, or how to have one do so. An event from outside also says
// which one the run means: by one detail and its value.

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  chips: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

/** What a wait names: its event binding, and one type or several. */
export interface Awaited {
  events: string;
  types: string[];
}

export const awaitedOf = (step: Readonly<Record<string, unknown>>): Awaited => {
  const types: unknown[] = Array.isArray(step.eventType)
    ? step.eventType
    : [step.eventType];
  return {
    events: typeof step.events === "string" ? step.events : "",
    types: types.filter((each): each is string => typeof each === "string"),
  };
};

/** An event's words: this release's own, a reply, or its type read as words. */
const useEventName = (): ((type: string, reply: boolean) => string) => {
  const { t } = useLingui();
  return (type, reply) =>
    reply
      ? t`Someone replies to this workflow's email`
      : eventNameOf(type, humanized(type));
};

/** A choice of the list, by its binding and its type. */
const keyOf = (alias: string, type: string): string =>
  JSON.stringify([alias, type]);

/**
 * Whether a reply can reach the wait: which earlier email gives this
 * workflow's own address to reply to, and whether it surely ran; and what to
 * do where none does. Said, never enforced: the draft saves either way.
 */
const ReplyGuidance = ({
  document,
  alias,
  data,
  step,
}: {
  document: Record<string, unknown>;
  alias: string;
  data: readonly ShownData[];
  step: string;
}) => {
  const { t } = useLingui();
  const order = stepRecordsOf(document).map((each) => each.id);
  const earlier = replyAddressSteps(document, alias).filter(
    (each) => order.indexOf(each.id) < order.indexOf(step)
  );
  // What this step may read ran before it, on every way to it; what a rule
  // may skip, or stands on one way of a branch, may not have.
  const ran = new Set(
    data.flatMap(({ source, maybe }) =>
      source.kind === "step" && !maybe ? [source.id] : []
    )
  );
  const sure = earlier.filter((each) => ran.has(String(each.id)));
  const names = formatList(
    (sure.length > 0 ? sure : earlier).map((each) =>
      stepTitle(
        String(each.id),
        typeof each.title === "string" ? each.title : undefined
      )
    )
  );
  if (sure.length > 0) {
    return (
      <Text color="muted" size="sm">
        {t`Hears replies to ${names}, which gives this workflow's own address to reply to.`}
      </Text>
    );
  }
  return (
    <Alert appearance="subtle" variant="warning">
      <AlertTitle>
        {earlier.length > 0
          ? t`A reply may not reach this step`
          : t`No reply can reach this step yet`}
      </AlertTitle>
      <AlertDescription>
        {earlier.length > 0
          ? t`${names} may not run before this step. Then nobody has an email to reply to, and this step waits until its time is up.`
          : t`Send an email in a step before this one, with “Address for replies” as who it replies to.`}
      </AlertDescription>
    </Alert>
  );
};

export const EventField = ({
  document,
  awaited,
  locked,
  data,
  step,
  onAwaited,
}: {
  document: Record<string, unknown>;
  /** The step that waits, by ID. */
  step: string;
  /** What the step may read, by which what ran before it is known. */
  data: readonly ShownData[];
  awaited: Awaited;
  locked: boolean;
  onAwaited: (awaited: Awaited) => void;
}) => {
  const { t } = useLingui();
  const nameOf = useEventName();
  const known = eventChoices(document);
  // One the draft names without its source is still what it waits for.
  const missing = awaited.types.filter(
    (type) =>
      !known.some((each) => each.alias === awaited.events && each.type === type)
  );
  const choices = [
    ...known,
    ...missing.map((type) => ({
      alias: awaited.events,
      type,
      holder: awaited.events,
      reply: false,
    })),
  ];
  const reply = known.some(
    (each) =>
      each.reply &&
      each.alias === awaited.events &&
      awaited.types.includes(each.type)
  );
  const [only] = awaited.types;
  return (
    <div {...stylex.props(styles.stack)}>
      <Field>
        {/* Another event is the chat's to set up: said behind the mark, as
        what a reply needs stays in view. */}
        <FieldHead
          info={
            reply ? undefined : t`For another event, ask Grasp in the chat.`
          }
          label={t`Goes on when`}
        >
          <FieldLabel>{t`Goes on when`}</FieldLabel>
        </FieldHead>
        {awaited.types.length > 1 ? (
          <span {...stylex.props(styles.chips)}>
            {awaited.types.map((type) => (
              <Badge
                key={type}
                onRemove={
                  locked
                    ? undefined
                    : () => {
                        onAwaited({
                          ...awaited,
                          types: awaited.types.filter((each) => each !== type),
                        });
                      }
                }
                variant="secondary"
              >
                {nameOf(type, false)}
              </Badge>
            ))}
          </span>
        ) : (
          <Select
            disabled={locked}
            items={choices.map((each) => ({
              value: keyOf(each.alias, each.type),
              label: nameOf(each.type, each.reply),
              ...(each.reply ? {} : { description: humanized(each.holder) }),
            }))}
            onValueChange={(value) => {
              const picked = choices.find(
                (each) => keyOf(each.alias, each.type) === value
              );
              if (picked !== undefined) {
                onAwaited({ events: picked.alias, types: [picked.type] });
              }
            }}
            value={only === undefined ? null : keyOf(awaited.events, only)}
          >
            <SelectTrigger truncate>
              <SelectValue placeholder={t`Choose an event`} />
            </SelectTrigger>
            <SelectContent />
          </Select>
        )}
      </Field>
      {reply ? (
        <ReplyGuidance
          alias={awaited.events}
          data={data}
          document={document}
          step={step}
        />
      ) : null}
    </div>
  );
};

/** A JSON Pointer as a person writes where a detail is: `/order/id` as `order.id`. */
export const detailOf = (pointer: string): string =>
  pointer
    .split("/")
    .slice(1)
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");

/** And back; a detail nobody changed keeps its own pointer, dots in a name included. */
export const pointerOfDetail = (detail: string, was: unknown): string => {
  if (typeof was === "string" && detailOf(was) === detail) {
    return was;
  }
  return detail
    .split(".")
    .map((part) => `/${part.replaceAll("~", "~0").replaceAll("/", "~1")}`)
    .join("");
};

/** Which of an outside source's events the run means: one detail, and its value. */
export const EventMatch = ({
  match,
  data,
  locked,
  onMatch,
  onLeave,
}: {
  match: unknown;
  data: readonly ShownData[];
  locked: boolean;
  onMatch: OnValue;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const held = isRecord(match) ? match : {};
  const pointer = typeof held.field === "string" ? held.field : "";
  return (
    <FieldParts
      description={t`Name the detail that ties the event to this run, so a run never takes another's.`}
      label={t`Match a specific event`}
    >
      <Input
        aria-label={t`Detail of the event`}
        onBlur={onLeave}
        onValueChange={(typed: string) => {
          const detail = typed.trim();
          onMatch(
            detail === ""
              ? undefined
              : {
                  equals: "",
                  ...held,
                  field: pointerOfDetail(detail, held.field),
                },
            false
          );
        }}
        placeholder={t`Detail to match, such as invoice`}
        readOnly={locked}
        value={detailOf(pointer)}
      />
      {pointer === "" ? null : (
        <ValueEditor
          data={data}
          label={t({ message: "is", context: "a rule: something is a value" })}
          locked={locked}
          onLeave={onLeave}
          onValue={(equals, now) => {
            onMatch({ ...held, equals }, now);
          }}
          value={held.equals ?? ""}
        />
      )}
    </FieldParts>
  );
};
