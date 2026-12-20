import { isGraspKind } from "@grasp-os/shared/brain-code";
import type { GraspEntityKind } from "@grasp-os/shared/brain-code";
import type {
  BrainEntityKind,
  BrainEntityRef,
  BrainEntityListed,
  BrainMemoryAttribute,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import { Text } from "@grasp-os/ui/components/text";
import {
  AppWindowIcon,
  BuildingIcon,
  CableIcon,
  CircleUserIcon,
  FolderKanbanIcon,
  InboxIcon,
  LockIcon,
  RepeatIcon,
  TagIcon,
  TextIcon,
  UsersIcon,
  WorkflowIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";
import type { ReactNode } from "react";

import { keyLabel, attributeLabelOf } from "./attribute-labels.ts";

// The words of the Brain's Memories page (memories-page.tsx): what a kind
// of thing and an attribute are called, where a memory came from, an
// entity's name or the words for one without, and a quiet line of facts
// about a card or a document, each its own message.

const styles = stylex.create({
  // Facts side by side, a quiet dot between them, wrapping as a line does.
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
});

/** A kind of thing the Brain remembers, as the page names one. */
export const useKindName = (): ((kind: BrainEntityKind) => string) => {
  const { t } = useLingui();
  const names: Record<GraspEntityKind, string> = {
    person: t({
      message: "Person",
      context: "a kind of thing the Brain remembers, as one",
    }),
    team: t({
      message: "Team",
      context: "a kind of thing the Brain remembers, as one",
    }),
    customer: t({
      message: "Customer",
      context: "a kind of thing the Brain remembers, as one",
    }),
    supplier: t({
      message: "Supplier",
      context: "a kind of thing the Brain remembers, as one",
    }),
    project: t({
      message: "Project",
      context: "a kind of thing the Brain remembers, as one",
    }),
    product: t({
      message: "Product",
      context: "a kind of thing the Brain remembers, as one",
    }),
    tool: t({
      message: "Tool",
      context: "a kind of thing the Brain remembers, as one",
    }),
    routine: t({
      message: "Routine",
      context: "a kind of thing the Brain remembers, as one",
    }),
    app: t({
      message: "App",
      context: "a kind of thing the Brain remembers, as one",
    }),
    workflow: t({
      message: "Workflow",
      context: "a kind of thing the Brain remembers, as one",
    }),
    connection: t({
      message: "Connection",
      context: "a kind of thing the Brain remembers, as one",
    }),
    term: t({
      message: "Term",
      context: "a kind of thing the Brain remembers, as one",
    }),
  };
  return (kind) => (isGraspKind(kind) ? names[kind] : keyLabel(kind));
};

/** The icon of each kind of thing the Brain remembers, for its tile. */
const kindIcons: Record<GraspEntityKind, IconData> = {
  person: CircleUserIcon,
  team: UsersIcon,
  customer: BuildingIcon,
  supplier: InboxIcon,
  project: FolderKanbanIcon,
  product: TagIcon,
  tool: WrenchIcon,
  routine: RepeatIcon,
  app: AppWindowIcon,
  workflow: WorkflowIcon,
  connection: CableIcon,
  term: TextIcon,
};

/** An entity's icon: a lock for what is the person's alone, else its kind's. */
export const entityIcon = (
  entity: BrainEntityRef,
  kind: BrainEntityKind
): IconData => {
  if (entity.store === "own") {
    return LockIcon;
  }
  return isGraspKind(kind) ? kindIcons[kind] : TagIcon;
};

/** How many memories, as a card or a document counts them: "#+" when there are more than were read. */
export const memoryCount = (count: number, more = false): string =>
  more
    ? plural(count, {
        one: "#+ memory",
        other: "#+ memories",
      })
    : plural(count, {
        one: "# memory",
        other: "# memories",
      });

/** "Only you", for a memory or an entity nobody else may read. */
export const useOnlyYou = (): string => {
  const { t } = useLingui();
  return t({ message: "Only you", context: "a memory nobody else may read" });
};

/**
 * A quiet line of facts (whose it is, how many memories), each its own
 * words, a dot between them that a screen reader skips.
 */
export const MetaLine = ({
  facts,
  id,
}: {
  facts: readonly ReactNode[];
  id?: string;
}) => (
  <Text as="span" color="muted" size="xs" {...(id === undefined ? {} : { id })}>
    <span {...stylex.props(styles.meta)}>
      {facts.map((fact, index) => (
        <Fragment key={index}>
          {index === 0 ? null : <span aria-hidden="true">·</span>}
          <span>{fact}</span>
        </Fragment>
      ))}
    </span>
  </Text>
);

/**
 * An entity's name, or a word for one without: the person themselves,
 * one a correction of theirs stands for that they may no longer read, or
 * one with no name.
 */
export const EntityName = ({
  entity,
  you,
}: {
  entity: BrainEntityListed;
  you: boolean;
}) => {
  if (you) {
    return (
      <Trans context="the person themselves, as the Brain names them">
        You
      </Trans>
    );
  }
  if (entity.unreadable) {
    return <Trans>Something you corrected, which you can no longer read</Trans>;
  }
  return entity.name ?? <Trans>Without a name</Trans>;
};

/** What a memory is filed under, as the page names it. */
export const useAttributeLabel = (): ((
  attribute: BrainMemoryAttribute
) => string) => {
  const { i18n } = useLingui();
  return (attribute) => attributeLabelOf(attribute, i18n);
};

/** Where a memory came from: a source's version, or someone's own word. */
export const MemoryOrigin = ({ memory }: { memory: BrainMemoryShown }) => {
  const { source } = memory;
  if (source === null) {
    return memory.yours ? (
      <Trans>Your own word</Trans>
    ) : (
      <Trans>Someone&apos;s own word</Trans>
    );
  }
  const { version } = source;
  const label = {
    upload: <Trans>From an upload, version {version}</Trans>,
    chat: <Trans>From a chat, version {version}</Trans>,
    channel: <Trans>From a chat app, version {version}</Trans>,
    run: <Trans>From a workflow run, version {version}</Trans>,
    capture: <Trans>Fetched from a connection, version {version}</Trans>,
    interview: <Trans>From your interview, version {version}</Trans>,
    claim: <Trans>From what your team said, version {version}</Trans>,
    drawing: <Trans>From how a team works, version {version}</Trans>,
    opinion: (
      <Trans>From what people across the company say, version {version}</Trans>
    ),
    kickoff: <Trans>From the company&apos;s vision, version {version}</Trans>,
    record: <Trans>From an organization record, version {version}</Trans>,
    roster: <Trans>From the company&apos;s teams, version {version}</Trans>,
    connected: <Trans>Read from a shared connection, version {version}</Trans>,
    sync: <Trans>Copied from a connected system, version {version}</Trans>,
  }[source.source.producer];
  return label;
};
