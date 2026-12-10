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
  const names: Record<BrainEntityKind, string> = {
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
  return (kind) => names[kind];
};

/** The icon of each kind of thing the Brain remembers, for its tile. */
const kindIcons: Record<BrainEntityKind, IconData> = {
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
): IconData => (entity.store === "own" ? LockIcon : kindIcons[kind]);

/** How many memories, as a card or a document counts them. */
export const memoryCount = (count: number): string =>
  plural(count, {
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
  const { t } = useLingui();
  const labels: Record<BrainMemoryAttribute, string> = {
    account_owner: t({
      message: "Account owner",
      context: "what the Brain remembers about something",
    }),
    availability: t({
      message: "Availability",
      context: "what the Brain remembers about something",
    }),
    complaint: t({
      message: "Complaint",
      context: "what the Brain remembers about something",
    }),
    contact: t({
      message: "Contact",
      context: "what the Brain remembers about something",
    }),
    contract_end: t({
      message: "Contract end",
      context: "what the Brain remembers about something",
    }),
    contract_value: t({
      message: "Contract value",
      context: "what the Brain remembers about something",
    }),
    cost: t({
      message: "Cost",
      context: "what the Brain remembers about something",
    }),
    customer: t({
      message: "Customer",
      context: "what the Brain remembers about something",
    }),
    deadline: t({
      message: "Deadline",
      context: "what the Brain remembers about something",
    }),
    decision: t({
      message: "Decision",
      context: "what the Brain remembers about something",
    }),
    definition: t({
      message: "Definition",
      context: "what the Brain remembers about something",
    }),
    description: t({
      message: "Description",
      context: "what the Brain remembers about something",
    }),
    duration: t({
      message: "Duration",
      context: "what the Brain remembers about something",
    }),
    employer: t({
      message: "Employer",
      context: "what the Brain remembers about something",
    }),
    evidence: t({
      message: "Evidence",
      context: "what the Brain remembers about something",
    }),
    expertise: t({
      message: "Expertise",
      context: "what the Brain remembers about something",
    }),
    feature: t({
      message: "Feature",
      context: "what the Brain remembers about something",
    }),
    frequency: t({
      message: "Frequency",
      context: "what the Brain remembers about something",
    }),
    goal: t({
      message: "Goal",
      context: "what the Brain remembers about something",
    }),
    industry: t({
      message: "Industry",
      context: "what the Brain remembers about something",
    }),
    instruction: t({
      message: "Instruction",
      context: "what the Brain remembers about something",
    }),
    language: t({
      message: "Language",
      context: "what the Brain remembers about something",
    }),
    lead: t({
      message: "Lead",
      context: "what the Brain remembers about something",
    }),
    location: t({
      message: "Location",
      context: "what the Brain remembers about something",
    }),
    manager: t({
      message: "Manager",
      context: "what the Brain remembers about something",
    }),
    member: t({
      message: "Member",
      context: "what the Brain remembers about something",
    }),
    next_step: t({
      message: "Next step",
      context: "what the Brain remembers about something",
    }),
    owner: t({
      message: "Owner",
      context: "what the Brain remembers about something",
    }),
    owns: t({
      message: "Owns",
      context: "what the Brain remembers about something",
    }),
    preference: t({
      message: "Preference",
      context: "what the Brain remembers about something",
    }),
    price: t({
      message: "Price",
      context: "what the Brain remembers about something",
    }),
    promise: t({
      message: "Promise",
      context: "what the Brain remembers about something",
    }),
    purpose: t({
      message: "Purpose",
      context: "what the Brain remembers about something",
    }),
    renewal_date: t({
      message: "Renewal date",
      context: "what the Brain remembers about something",
    }),
    requirement: t({
      message: "Requirement",
      context: "what the Brain remembers about something",
    }),
    responsibility: t({
      message: "Responsibility",
      context: "what the Brain remembers about something",
    }),
    role: t({
      message: "Role",
      context: "what the Brain remembers about something",
    }),
    status: t({
      message: "Status",
      context: "what the Brain remembers about something",
    }),
    step: t({
      message: "Step",
      context: "what the Brain remembers about something",
    }),
    supplies: t({
      message: "Supplies",
      context: "what the Brain remembers about something",
    }),
    synonym: t({
      message: "Also called",
      context: "what the Brain remembers about something",
    }),
    team: t({
      message: "Team",
      context: "what the Brain remembers about something",
    }),
    terms: t({
      message: "Terms",
      context: "what the Brain remembers about something",
    }),
    trigger: t({
      message: "Trigger",
      context: "what the Brain remembers about something",
    }),
    used_by: t({
      message: "Used by",
      context: "what the Brain remembers about something",
    }),
    uses: t({
      message: "Uses",
      context: "what the Brain remembers about something",
    }),
    variant: t({
      message: "Variant",
      context: "what the Brain remembers about something",
    }),
    wait: t({
      message: "Wait",
      context: "what the Brain remembers about something",
    }),
  };
  return (attribute) => labels[attribute];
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
    roster: <Trans>From the company&apos;s teams, version {version}</Trans>,
    connected: <Trans>Read from a shared connection, version {version}</Trans>,
    sync: <Trans>Copied from a connected system, version {version}</Trans>,
  }[source.source.producer];
  return label;
};
