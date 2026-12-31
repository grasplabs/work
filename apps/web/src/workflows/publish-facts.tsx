import { isRecord } from "@grasp-os/shared/json";
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, KeyIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import { GroupLine, SettingsGroup } from "../settings/section.tsx";
import { followingSteps } from "./after-approval.ts";
import { stepAppOf } from "./canvas/step-app.tsx";
import type { StepCatalog } from "./canvas/step-app.tsx";
import { diagramApart, everyTask, stepName } from "./canvas/step-words.ts";
import { documentOf, stepWithId } from "./draft-document.ts";
import { rowTriggersOf, workflowBlock } from "./overview.ts";
import type { StartsWith } from "./overview.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { sectionLabels } from "./settings-sections.ts";
import { approvalContract } from "./step-bindings.ts";
import { fieldReaders, referencingSteps } from "./step-readers.ts";
import { triggerBlockText } from "./trigger-block.ts";
import { kindLabels, triggerLabel } from "./trigger-description.ts";
import { isUnmet, unmetBy } from "./trigger-inputs.ts";
import { unmetText } from "./trigger-readiness.ts";
import { useExpressionParser } from "./use-expression-parser.ts";
import { startsWords } from "./workflow-rows.tsx";

// What a workflow's Publish says of it before it goes live, besides who can
// open it and how its check stands (drafts/publish-popover.tsx): what starts
// it and what its steps work with, each opening its settings in the panel; the fields
// its steps still need; which answers people give change nothing, or don't
// hold back what follows; which triggers won't fit what it now asks for; and
// what an admin has to approve, once it is published, before it can run.

const styles = stylex.create({
  // A sentence each, one under the other.
  note: { display: "block" },
  // Before the words it is about, as Settings has it.
  asks: { display: "inline-flex", marginInlineEnd: space["1"] },
});

/** A section of a workflow's settings that Publish opens in its own panel. */
export type PublishPart = Extract<
  WorkflowSettingsSection,
  "triggers" | "files" | "sharing"
>;

/** What each part is called, in its row and over it once it is open: as Settings calls it. */
export const usePartTitles = (): Readonly<Record<PublishPart, string>> => {
  const { i18n } = useLingui();
  return {
    triggers: i18n._(sectionLabels.triggers),
    files: i18n._(sectionLabels.files),
    sharing: i18n._(sectionLabels.sharing),
  };
};

/**
 * A row of Publish that opens part `part` in its panel. Its press names the
 * part (`data-publish-part`), which is how focus finds it again on the way
 * back, whatever the page's language calls it.
 */
export const PartRow = ({
  part,
  icon,
  title,
  onOpen,
  children,
}: {
  part: PublishPart;
  icon: IconData;
  title: string;
  onOpen: () => void;
  /** What it says of the part, under its title. */
  children: ReactNode;
}) => (
  <Item asChild size="xs">
    <button data-publish-part={part} onClick={onOpen} type="button">
      <ItemMedia>
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{children}</ItemDescription>
      </ItemContent>
    </button>
  </Item>
);

/** What starts it, in words, or why nothing can. */
const StartsFact = ({
  triggers,
  startsWith,
  onOpen,
}: {
  triggers: readonly WorkflowTrigger[];
  startsWith: StartsWith;
  onOpen: () => void;
}) => {
  const { i18n } = useLingui();
  const titles = usePartTitles();
  const blocked = workflowBlock(triggers, startsWith);
  return (
    <PartRow
      icon={ZapIcon}
      onOpen={onOpen}
      part="triggers"
      title={titles.triggers}
    >
      {blocked === null ? (
        startsWords(rowTriggersOf(triggers, startsWith), i18n)
      ) : (
        <>
          <span aria-hidden {...stylex.props(styles.asks)}>
            <Badge dot variant="warning" />
          </span>
          {triggerBlockText(blocked, i18n)}
        </>
      )}
    </PartRow>
  );
};

/** The kinds of thing a workflow declares that an admin approves before a run may start: every kind but Apps, whose functions are allowed one by one. */
const approvedKinds = [
  "model",
  "connectors",
  "decisions",
  "events",
  "files",
  "brain",
] as const;

/** What a workflow uses of each kind, in words. */
const useUsedThingWords = (): Record<
  (typeof approvedKinds)[number],
  string
> => {
  const { t } = useLingui();
  return {
    model: t({ message: "AI", context: "what a workflow uses" }),
    connectors: t({ message: "connections", context: "what a workflow uses" }),
    decisions: t({
      message: "people’s decisions",
      context: "what a workflow uses",
    }),
    events: t({
      message: "events it waits for",
      context: "what a workflow uses",
    }),
    files: t({ message: "files", context: "what a workflow uses" }),
    brain: t({ message: "the Brain", context: "what a workflow uses" }),
  };
};

/** What the steps of `diagram` work with, by name where the page knows it; none for steps that stay in the workflow. */
const useUses = (
  diagram: WorkflowDiagram | null | undefined,
  catalog: StepCatalog
): { label: string; ownWord: boolean }[] => {
  const { t } = useLingui();
  const words = useUsedThingWords();
  const uses = new Map<string, boolean>();
  const add = (label: string, ownWord: boolean) => {
    if (!uses.has(label)) {
      uses.set(label, ownWord);
    }
  };
  for (const task of everyTask(diagram?.tasks ?? [])) {
    if (task.kind === "generate") {
      add(words.model, true);
    } else if (task.kind === "decide") {
      add(words.decisions, true);
    } else if (task.kind === "waitForEvent") {
      add(words.events, true);
    } else if (task.kind === "call") {
      const appName = stepAppOf(task.app, catalog)?.name;
      if (appName !== undefined) {
        add(appName, false);
      } else if (task.builtin === undefined) {
        add(
          t({ message: "connected apps", context: "what a workflow uses" }),
          true
        );
      } else if (task.builtin === "teammate") {
        add(t({ message: "a Soul", context: "what a workflow uses" }), true);
      } else {
        add(words[task.builtin], true);
      }
    }
  }
  return [...uses.entries()].map(([label, ownWord]) => ({ label, ownWord }));
};

/** What Publish says of a workflow, as its page read it, and where that leads. */
export interface PublishedWorkflow {
  id: string;
  /** What is published, as its canvas has it; none while it is read. */
  draft:
    | Pick<WorkflowDraft, "revision" | "source" | "diagram" | "problems">
    | undefined;
  /** What starts it, where the reader manages its triggers. */
  triggers: Loaded<WorkflowTrigger[]> | undefined;
  /** What its live version asks of them. */
  startsWith: StartsWith;
  catalog: StepCatalog;
  /** A section of its settings, as its page sets it. */
  renderPart: (part: PublishPart) => ReactNode;
  /** Opens a section of its settings in Publish's own panel. */
  onOpen: (part: PublishPart) => void;
  /** Told once a part open in Publish's panel was left, which may have changed it. */
  onPartLeft: (part: PublishPart) => void;
  /** Goes to its canvas, where its steps' fields are filled in. */
  onFill: () => void;
  /** Goes to its canvas with a step open, by ID. */
  onStep: (id: string) => void;
}

/** Capitalises the first letter of a standalone fact line without changing mid-sentence uses. */
const leadCaps = (text: string): string => {
  const [first] = text;
  return first === undefined
    ? text
    : `${first.toLocaleUpperCase()}${text.slice(first.length)}`;
};

/** What the steps of what is published work with, as a line of its own; empty for steps that stay in the workflow. */
const useUsesText = ({
  draft,
  catalog,
}: Pick<PublishedWorkflow, "draft" | "catalog">): string =>
  formatList(
    useUses(draft?.diagram, catalog).map(({ label, ownWord }, index) =>
      index === 0 && ownWord ? leadCaps(label) : label
    )
  );

/**
 * What it may use, open in Publish: what the version about to be published
 * works with, then what its live version may use, which doesn't know of the
 * former until it is live. Before a first version there is none: a line says
 * what shows once there is, and nothing of a live version is read.
 */
export const PublishUses = ({
  workflow,
  live,
}: {
  workflow: PublishedWorkflow;
  /** Its live version; null before the first. */
  live: number | null;
}) => {
  const { t } = useLingui();
  const usesText = useUsesText(workflow);
  return (
    <>
      {usesText === "" ? null : (
        <SettingsGroup flush headOnEdge title={t`Used by this version`}>
          <GroupLine>{usesText}</GroupLine>
        </SettingsGroup>
      )}
      {live === null ? (
        <Text color="muted" size="sm">
          {t`Permissions, apps, and run files show once published.`}
        </Text>
      ) : (
        workflow.renderPart("files")
      )}
    </>
  );
};

/** The rows Publish shows of the workflow, each opening its settings in the panel. */
export const PublishFacts = ({
  workflow: { draft, triggers, startsWith, catalog, onOpen },
}: {
  workflow: PublishedWorkflow;
}) => {
  const titles = usePartTitles();
  const usesText = useUsesText({ draft, catalog });
  const hasStarts = triggers?.state === "ready";
  const hasUses = usesText !== "";
  return (
    <>
      {hasStarts ? (
        <StartsFact
          onOpen={() => {
            onOpen("triggers");
          }}
          startsWith={startsWith}
          triggers={triggers.data}
        />
      ) : null}
      {hasStarts && hasUses ? <ItemSeparator /> : null}
      {hasUses ? (
        <PartRow
          icon={KeyIcon}
          onOpen={() => {
            onOpen("files");
          }}
          part="files"
          title={titles.files}
        >
          {usesText}
        </PartRow>
      ) : null}
    </>
  );
};

/**
 * Which of the triggers that are on couldn't start the workflow as it is
 * drafted: each keeps what it fills in when a new version goes live, so its
 * starts would be refused from then on. A trigger is set up against the
 * live version, so they are mended once it is published.
 */
export const PublishStarts = ({
  workflow: { id, draft, triggers, onOpen },
}: {
  workflow: PublishedWorkflow;
}) => {
  const { t, i18n } = useLingui();
  const on =
    triggers?.state === "ready"
      ? triggers.data.filter(({ enabled }) => enabled)
      : [];
  const reads = on.length > 0 && draft !== undefined;
  const { loaded, current, again } = useHeldCoreRead(
    reads ? `${id}/${draft.revision}` : "none",
    async (session) =>
      reads ? await session.workflowResources.startForm(id, "draft") : undefined
  );
  if (!reads || !current || loaded === undefined) {
    return null;
  }
  if (loaded.state !== "ready") {
    return (
      <Alert variant="warning">
        <AlertTitle>
          {t`Grasp couldn’t check whether what starts it still fits`}
        </AlertTitle>
        <AlertAction>
          <Button onClick={again} size="xs" variant="outline">
            {t`Try again`}
          </Button>
        </AlertAction>
      </Alert>
    );
  }
  const args = loaded.data?.args ?? null;
  const left = on
    .map((trigger) => ({ trigger, unmet: unmetBy(trigger, args) }))
    .filter(({ unmet }) => isUnmet(unmet));
  const count = left.length;
  return count === 0 ? null : (
    <Alert variant="warning">
      <AlertTitle>
        {t`${plural(count, {
          one: "# trigger can’t start this version",
          other: "# triggers can’t start this version",
        })}`}
      </AlertTitle>
      <AlertDescription>
        {left.map(({ trigger, unmet }) => (
          <span key={trigger.id} {...stylex.props(styles.note)}>
            {`${triggerLabel(trigger) ?? i18n._(kindLabels[trigger.kind])}: ${unmetText(unmet, i18n)}`}
          </span>
        ))}
        <span {...stylex.props(styles.note)}>
          {t`From the moment you publish until you edit it, what arrives is refused and never starts later.`}
        </span>
      </AlertDescription>
      <AlertAction>
        <Button
          onClick={() => {
            onOpen("triggers");
          }}
          size="xs"
          variant="outline"
        >
          {t`See when it runs`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** Goes to the step a notice is about, the first of `count`: `one` where it is the only one. */
const OpenFirst = ({
  count,
  one,
  many,
  onOpen,
}: {
  count: number;
  one: string;
  many: string;
  onOpen: () => void;
}) => (
  <AlertAction>
    <Button onClick={onOpen} size="xs" variant="outline">
      {count === 1 ? one : many}
    </Button>
  </AlertAction>
);

/** Which people the draft asks whose answer nothing reads: `unread`, at least one. */
const UnreadAnswers = ({
  unread,
  onStep,
}: {
  unread: readonly DiagramTask[];
  onStep: (id: string) => void;
}) => {
  const { t } = useLingui();
  const steps = formatList(unread.map(stepName));
  const count = unread.length;
  return (
    <Alert variant="warning">
      {/* Not that someone declines: an App's form may only ask for details. */}
      <AlertTitle>
        {t`${plural(count, {
          one: "An answer won’t change what happens",
          other: "# answers won’t change what happens",
        })}`}
      </AlertTitle>
      <AlertDescription>
        {t`${plural(count, {
          one: `This workflow doesn’t use the answer from ${steps}.`,
          other: `This workflow doesn’t use the answers from ${steps}.`,
        })}`}
      </AlertDescription>
      <OpenFirst
        count={count}
        many={t`Open the first step`}
        one={t`Open this step`}
        onOpen={() => {
          const [first] = unread;
          if (first !== undefined) {
            onStep(first.id);
          }
        }}
      />
    </Alert>
  );
};

/** An approval, and the later actions its answer doesn't hold back. */
interface Unheld {
  approval: DiagramTask;
  actions: readonly DiagramTask[];
}

/** Which later actions may run without a yes to an approval: `unheld`, at least one. */
const UnheldActions = ({
  unheld,
  onStep,
}: {
  unheld: readonly Unheld[];
  onStep: (id: string) => void;
}) => {
  const { t } = useLingui();
  const count = new Set(
    unheld.flatMap(({ actions }) => actions.map(({ id }) => id))
  ).size;
  return (
    <Alert variant="warning">
      <AlertTitle>
        {t`${plural(count, {
          one: "An action may run without a yes",
          other: "# actions may run without a yes",
        })}`}
      </AlertTitle>
      <AlertDescription>
        {unheld.map(({ approval, actions }) => {
          const steps = formatList(actions.map(stepName));
          const asked = stepName(approval);
          return (
            <span key={approval.id} {...stylex.props(styles.note)}>
              {t`Without a yes to “${asked}”, the following may still run: ${steps}.`}
            </span>
          );
        })}
      </AlertDescription>
      <OpenFirst
        count={unheld.length}
        many={t`Open the first approval`}
        one={t`Open the approval`}
        onOpen={() => {
          const [first] = unheld;
          if (first !== undefined) {
            onStep(first.approval.id);
          }
        }}
      />
    </Alert>
  );
};

/** Whether step `id` of `source`, which asks people, asks for a yes: an App's own form may only ask for details, unless something acts on its yes. */
const asksForYes = (source: string, id: string): boolean => {
  const document = documentOf(source);
  const alias = stepWithId(document, id)?.decision;
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  const decisions = isRecord(bindings.decisions) ? bindings.decisions : {};
  const binding = typeof alias === "string" ? decisions[alias] : undefined;
  return (
    (isRecord(binding) && binding.contract === approvalContract) ||
    fieldReaders(source, id, "approved").length > 0
  );
};

/**
 * What the answers of the people the draft asks don't do, as each step's own
 * panel tells (after-step.tsx): one nothing reads, no step and not what
 * the workflow gives back, so a no stops and changes nothing; and one that is
 * read, yet holds back no later action, so an approval looks like a safeguard
 * it isn't. An answer is in one of the two at most. The check passes all the
 * same, and it may be meant, so it is said and stops no publish. A draft
 * that doesn't pass has no diagram, and nothing is said of it.
 */
export const PublishAnswers = ({
  workflow: { draft, onStep },
}: {
  workflow: PublishedWorkflow;
}) => {
  const diagram = draft?.diagram ?? null;
  const tasks = diagram === null ? [] : everyTask(diagramApart(diagram).tasks);
  const asking = tasks.filter(({ kind }) => kind === "decide");
  const parser = useExpressionParser(asking.length > 0);
  if (draft === undefined || parser !== "ready") {
    return null;
  }
  const { source } = draft;
  const unread = asking.filter(
    ({ id }) => referencingSteps(source, id).length === 0
  );
  const unheld = asking.flatMap((approval): Unheld[] => {
    if (unread.includes(approval) || !asksForYes(source, approval.id)) {
      return [];
    }
    const ids = followingSteps(source, approval.id).unheld;
    const actions = tasks.filter(({ id }) => ids.includes(id));
    return actions.length === 0 ? [] : [{ approval, actions }];
  });
  return (
    <>
      {unread.length === 0 ? null : (
        <UnreadAnswers onStep={onStep} unread={unread} />
      )}
      {unheld.length === 0 ? null : (
        <UnheldActions onStep={onStep} unheld={unheld} />
      )}
    </>
  );
};

/** The kinds of thing the draft `source` declares it uses (`model`, `connectors`, `apps`, ...): its diagram can't always tell which a step calls. */
const declaredIn = (source: string): ReadonlySet<string> => {
  let written: unknown;
  try {
    written = JSON.parse(source);
  } catch {
    return new Set();
  }
  const bindings = isRecord(written) ? written.bindings : undefined;
  return new Set(
    Object.entries(isRecord(bindings) ? bindings : {}).flatMap(
      ([kind, declared]) =>
        isRecord(declared) && Object.keys(declared).length > 0 ? [kind] : []
    )
  );
};

/** The Apps the steps of `diagram` call, by title, where the reader may open them. */
const appsIn = (diagram: WorkflowDiagram | null): string[] => [
  ...new Set(
    everyTask(diagram?.tasks ?? []).flatMap(({ app }) =>
      app?.kind === "app" ? [app.title] : []
    )
  ),
];

/**
 * Whether runs of what is published surely wait for an admin's approval:
 * nothing a first version uses can have been approved, nor any later
 * version's connections, which are approved for each version. Whether the
 * rest of a later version was approved before isn't known here. Publish says
 * so where it says where the workflow stands (drafts/publish-popover.tsx),
 * in sight on the smallest phone; `PublishNotes` says of what.
 */
export const waitsForApproval = (
  live: number | null,
  draft: PublishedWorkflow["draft"]
): boolean => {
  const declared = declaredIn(draft?.source ?? "");
  return live === null
    ? approvedKinds.some((kind) => declared.has(kind))
    : declared.has("connectors");
};

/**
 * What the draft still needs once it is published, as publishing alone lets
 * nothing run: what of it `waitsForApproval`, and what may, as a condition.
 * The Apps it calls stop no start: each function is allowed once, for
 * whoever a run acts for.
 */
export const PublishNotes = ({
  live,
  workflow: { draft },
}: {
  live: number | null;
  workflow: PublishedWorkflow;
}) => {
  const { t } = useLingui();
  const words = useUsedThingWords();
  const declared = declaredIn(draft?.source ?? "");
  const approved = approvedKinds.filter((kind) => declared.has(kind));
  if (draft === undefined) {
    return null;
  }
  const connects = declared.has("connectors");
  const notes: string[] = [];
  if (live === null && approved.length > 0) {
    const needs = formatList(approved.map((kind) => words[kind]));
    notes.push(t`Using ${needs} requires admin approval after you publish.`);
  }
  if (live !== null && connects) {
    notes.push(
      t`Once you publish, new runs can’t start until its connections have admin approval for this version.`
    );
  }
  if (live !== null && approved.length > (connects ? 1 : 0)) {
    notes.push(t`Anything new it uses needs admin approval before it can run.`);
  }
  if (connects) {
    notes.push(t`Only people with access to its connections can start it.`);
  }
  if (declared.has("apps")) {
    const titles = appsIn(draft.diagram);
    const apps =
      titles.length === 0
        ? t({ message: "the apps it calls", context: "what a workflow uses" })
        : formatList(titles);
    notes.push(
      t`What it does in ${apps} needs admin approval once; Grasp in the chat can ask for that. It works for people who can open ${apps}.`
    );
  }
  return notes.length === 0 ? null : (
    <Alert appearance="subtle" icon={KeyIcon}>
      <AlertDescription>
        {notes.map((note) => (
          <span key={note} {...stylex.props(styles.note)}>
            {note}
          </span>
        ))}
      </AlertDescription>
    </Alert>
  );
};

/**
 * What the steps of `draft` still need, each in words by where the draft's
 * check places it (`call.missing_input`, `call.invalid_address`,
 * `end.missing_result`, `workflow.teammate_unavailable`): the step by its
 * name on the canvas, the field by its own.
 */
export const useUnfilled = (
  draft: PublishedWorkflow["draft"]
): ReadonlyMap<string, string> => {
  const { t } = useLingui();
  const tasks =
    draft === undefined || draft.diagram === null
      ? []
      : everyTask(diagramApart(draft.diagram).tasks);
  return new Map(
    (draft?.problems ?? []).flatMap(({ code, pointer }) => {
      const holders: Record<string, string> = {
        "call.missing_input": "args",
        "call.invalid_address": "args",
        "end.missing_result": "result",
        "workflow.teammate_unavailable": "teammate",
      };
      const holder = holders[code];
      const task =
        holder === undefined
          ? undefined
          : tasks.find((each) =>
              `${pointer}/`.startsWith(`${each.pointer}/${holder}/`)
            );
      if (holder === undefined || task === undefined) {
        return [];
      }
      const step = stepName(task);
      if (holder === "teammate") {
        return [[pointer, t`Choose another Soul in “${step}”`] as const];
      }
      const path = pointer.slice(`${task.pointer}/${holder}/`.length);
      if (path === "") {
        return [[pointer, t`Choose what “${step}” gives back`] as const];
      }
      const field = path
        .split("/")
        .map((part) =>
          humanized(part.replaceAll("~1", "/").replaceAll("~0", "~"))
        )
        .join(" › ");
      if (code === "call.invalid_address") {
        return [
          [
            pointer,
            t`Give “${field}” in “${step}” a whole email address`,
          ] as const,
        ];
      }
      return [[pointer, t`Fill in “${field}” in “${step}”`] as const];
    })
  );
};
