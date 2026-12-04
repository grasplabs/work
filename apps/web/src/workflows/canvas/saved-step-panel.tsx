import { Badge } from "@grasp-os/ui/components/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  ArrowRightIcon,
  CircleHelpIcon,
  ClockIcon,
  FileIcon,
  GlobeIcon,
  HistoryIcon,
  MailIcon,
  RepeatIcon,
  SparklesIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { HealthPanel } from "../nodes/health-panel.tsx";
import type { BoardCard } from "./build-graph.ts";
import { humanized, titleOf } from "./document-board.ts";
import type { DocumentStep } from "./document-board.ts";

// The panel a saved workflow's step opens on the build canvas: its real
// title, what kind of step it is, and its own fields as the draft holds
// them. How it has gone and its runs say so calmly until a run has been
// read for it: no sample numbers. Read only: changes go through the chat
// or the code view for now.

/** Fields that place a step, not set it: drawn as the board, never listed. */
const placing = new Set(["id", "type", "title", "then", "else", "do", "try"]);

/** Fields read as how a step behaves, not what it does: the Settings tab. */
const behaving = new Set(["timeout", "state", "catch", "while", "if"]);

/** Each field's name, as a person reads it. */
const fieldNames: Record<string, MessageDescriptor> = {
  condition: msg`Condition`,
  instructions: msg`Instructions`,
  input: msg`Input`,
  returns: msg`Returns`,
  prompt: msg`Question`,
  recipients: msg`Who decides`,
  decision: msg`Decision`,
  connection: msg`Connection`,
  action: msg`Action`,
  files: msg`Files`,
  brain: msg`Brain`,
  app: msg`App`,
  function: msg`Function`,
  args: msg`Arguments`,
  items: msg`Items`,
  for: msg`Waits for`,
  until: msg`Waits until`,
  events: msg`Events`,
  eventType: msg`Event`,
  match: msg`Matches`,
  error: msg`Stops with`,
  timeout: msg`Gives up after`,
  state: msg`Keeps`,
  catch: msg`When it fails`,
  while: msg`While`,
  if: msg`Only when`,
};

/** Each card's kind, as a person reads it. */
const kindNames: Record<string, MessageDescriptor> = {
  ai: msg`Ask AI`,
  approval: msg`Ask a person`,
  if: msg`If`,
  each: msg`For each`,
  wait: msg`Wait`,
  end: msg`End`,
  http: msg`Do`,
  "send-mail": msg`Send an email`,
  files: msg`Files`,
};

const marks = new Map<string, typeof ArrowRightIcon>([
  ["ai", SparklesIcon],
  ["approval", UsersIcon],
  ["if", CircleHelpIcon],
  ["each", RepeatIcon],
  ["wait", ClockIcon],
  ["end", HistoryIcon],
  ["http", GlobeIcon],
  ["send-mail", MailIcon],
  ["files", FileIcon],
]);

const markOf = (offer: string) => marks.get(offer) ?? ArrowRightIcon;

/** A field's value as text: an expression as written, text as it is, the rest as compact JSON. */
const textOf = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "$expr" in value &&
    typeof value.$expr === "string"
  ) {
    return value.$expr;
  }
  if (Array.isArray(value) && value.every((each) => typeof each === "string")) {
    return value.join(", ");
  }
  return JSON.stringify(value) ?? "";
};

const FieldList = ({ fields }: { fields: [string, unknown][] }) => {
  const { t, i18n } = useLingui();
  if (fields.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t`Nothing to set here`}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ItemGroup>
      {fields.map(([key, value]) => {
        const name = fieldNames[key];
        return (
          <Item key={key} size="sm">
            <ItemContent>
              <ItemTitle>
                {name === undefined ? humanized(key) : i18n._(name)}
              </ItemTitle>
              <ItemDescription>{textOf(value)}</ItemDescription>
            </ItemContent>
          </Item>
        );
      })}
    </ItemGroup>
  );
};

/** The panel of a saved workflow's step, read only. */
export const SavedStepPanel = ({
  card,
  step,
  onClose,
}: {
  card: BoardCard;
  step: DocumentStep;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const fields = Object.entries(step).filter(([key]) => !placing.has(key));
  const kind = kindNames[card.offer];
  const noRuns = (
    <Empty>
      <EmptyHeader>
        <EmptyMedia icon={HistoryIcon} variant="icon" />
        <EmptyTitle>{t`No runs to show yet`}</EmptyTitle>
        <EmptyDescription>
          {t`Once the workflow runs, what this step did shows here.`}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
  return (
    <HealthPanel
      line={kind === undefined ? "" : i18n._(kind)}
      mark={<IconTile icon={markOf(card.offer)} />}
      name={titleOf(step)}
      onClose={onClose}
      overview={
        <FieldList fields={fields.filter(([key]) => !behaving.has(key))} />
      }
      runs={noRuns}
      settings={
        <FieldList fields={fields.filter(([key]) => behaving.has(key))} />
      }
      setup={
        <FieldList fields={fields.filter(([key]) => !behaving.has(key))} />
      }
      state={
        <Badge size="sm" variant="secondary">
          {t`Read only`}
        </Badge>
      }
    />
  );
};
