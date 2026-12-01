import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@grasp-os/ui/components/prompt-input";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { PlayIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { chatPresence } from "../chat/chat-presence.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { FlowCanvas } from "../workflows/canvas/flow-canvas.tsx";
import { FlowGraph } from "../workflows/canvas/flow-graph.tsx";
import type { GraphInsertAt } from "../workflows/canvas/flow-graph.tsx";
import { FlowOverview } from "../workflows/canvas/flow-overview.tsx";
import { FlowPhases } from "../workflows/canvas/flow-phases.tsx";
import { FlowSpine } from "../workflows/canvas/flow-spine.tsx";
import { FlowTree } from "../workflows/canvas/flow-tree.tsx";
import { FlowWrap } from "../workflows/canvas/flow-wrap.tsx";
import {
  samplePhases,
  sampleRun,
  sampleSettings,
  sampleTasks,
  sampleTasksInOrder,
} from "../workflows/canvas/sample.ts";
import { stepKinds } from "../workflows/canvas/step-kinds.ts";
import type { StepKindName } from "../workflows/canvas/step-kinds.ts";
import { StepPanel } from "../workflows/canvas/step-panel.tsx";

// Concepts for the workflow canvas (concept/workflow-canvas only, never
// merged): one sample workflow drawn after Ruben's references, a concept
// a letter (`?c=a`), to choose from.

const styles = stylex.create({
  // Concept B: Grasp's chat on the left, the canvas taking the rest.
  split: { display: "flex", flexGrow: 1, minHeight: 0 },
  chat: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "24rem",
    padding: space["4"],
    gap: space["4"],
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  thread: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["4"],
    overflowY: "auto",
  },
});

/** The concept's bar: its name, Live, and its few actions. */
const Bar = ({
  switcher,
  status,
}: {
  switcher: ReactNode;
  status?: ReactNode;
}) => {
  const { t } = useLingui();
  const back = { label: t`Workflows`, to: "/workflows" } as const;
  return (
    <ItemBar
      actions={
        <>
          {switcher}
          <Button size="sm" variant="ghost">{t`Runs`}</Button>
          <Button size="sm" variant="ghost">{t`Settings`}</Button>
          <Button size="sm" variant="outline">
            <Icon icon={PlayIcon} />
            {t`Run`}
          </Button>
          <Button size="sm">{t`Publish`}</Button>
        </>
      }
      back={back}
      name="Client onboarding"
      state={<Badge variant="success">{t`Live`}</Badge>}
      status={status}
    />
  );
};

/** Which concept shows: A, B or C, for the comparison only. */
const Switcher = ({ concept }: { concept: string }) => {
  const navigate = useNavigate();
  return (
    <ToggleGroup
      aria-label="Concept"
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          void navigate({ to: "/workflows/concept", search: { c: value } });
        }
      }}
      size="sm"
      value={[concept]}
    >
      <ToggleGroupItem value="a">A</ToggleGroupItem>
      <ToggleGroupItem value="b">B</ToggleGroupItem>
      <ToggleGroupItem value="c">C</ToggleGroupItem>
      <ToggleGroupItem value="d">D</ToggleGroupItem>
      <ToggleGroupItem value="e">E</ToggleGroupItem>
    </ToggleGroup>
  );
};

const starts = "When an email arrives at aanvragen@";

/** Concept B's chat: how the workflow was asked for, and the box to change it. */
const BuilderChat = () => (
  <aside aria-label="Chat" {...stylex.props(styles.chat)}>
    <div {...stylex.props(styles.thread)}>
      <Message align="end">
        <MessageContent>
          When a new client application comes in by email, set them up and send
          a welcome mail once Finance approves.
        </MessageContent>
      </Message>
      <Message status="done">
        <MessageContent>
          <MessageResponse>
            I made **Client onboarding** in three phases: *Intake* reads the
            email and checks a client is named, *Review* reads each document and
            asks Finance to approve, *Welcome* waits for the signed contract and
            sends the welcome email. The last run is waiting for the contract.
          </MessageResponse>
        </MessageContent>
      </Message>
    </div>
    <PromptInput aria-label="Change it">
      <PromptInputBody>
        <PromptInputTextarea
          aria-label="Change it"
          placeholder="Say what should change"
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputSubmit />
      </PromptInputFooter>
    </PromptInput>
  </aside>
);

/** What a new step of each kind is set by, empty, for its panel. */
const newSettings: Readonly<Record<StepKindName, Record<string, string>>> = {
  call: { app: "", action: "" },
  generate: { instructions: "" },
  if: { condition: "" },
  decide: { who: "", question: "" },
  forEach: { items: "" },
  waitForEvent: { event: "", timeout: "" },
  wait: { timeout: "" },
  try: {},
  raise: { reason: "" },
};

/** Every step, its branches' steps too. */
const allOf = (tasks: readonly DiagramTask[]): DiagramTask[] =>
  tasks.flatMap((task) => [
    task,
    ...allOf(task.scopes.flatMap((scope) => scope.tasks)),
  ]);

/** The steps with `id` changed by `change`, wherever it stands. */
const changed = (
  tasks: readonly DiagramTask[],
  id: string,
  change: (task: DiagramTask) => DiagramTask
): DiagramTask[] =>
  tasks.map((task) =>
    task.id === id
      ? change(task)
      : {
          ...task,
          scopes: task.scopes.map((scope) => ({
            ...scope,
            tasks: changed(scope.tasks, id, change),
          })),
        }
  );

/** The steps without `id`, wherever it stood. */
const without = (tasks: readonly DiagramTask[], id: string): DiagramTask[] =>
  tasks
    .filter((task) => task.id !== id)
    .map((task) => ({
      ...task,
      scopes: task.scopes.map((scope) => ({
        ...scope,
        tasks: without(scope.tasks, id),
      })),
    }));

/** The steps with `task` put in at `at`. */
const inserted = (
  tasks: readonly DiagramTask[],
  at: GraphInsertAt,
  task: DiagramTask
): DiagramTask[] =>
  at.parent === null
    ? tasks.toSpliced(at.index, 0, task)
    : changed(tasks, at.parent, (parent) => ({
        ...parent,
        scopes: parent.scopes.map((scope, index) =>
          index === at.scope
            ? { ...scope, tasks: scope.tasks.toSpliced(at.index, 0, task) }
            : scope
        ),
      }));

/** The tabs of concept E's page, each its own address. */
const ConceptTabs = ({ tab }: { tab: string }) => {
  const { t } = useLingui();
  return (
    <TabsNav aria-label={t`Workflow`}>
      <TabsLink asChild current={tab !== "overview"}>
        <Link search={{ c: "e" }} to="/workflows/concept">
          {t`Canvas`}
        </Link>
      </TabsLink>
      <TabsLink asChild current={tab === "overview"}>
        <Link search={{ c: "e", tab: "overview" }} to="/workflows/concept">
          {t`Overview`}
        </Link>
      </TabsLink>
    </TabsNav>
  );
};

/**
 * Concept E: concept A's line, its lines joined card to card, its phases
 * as a strip over it, a step opening beside it to change; and an Overview
 * that explains the workflow to someone opening it. Changes stay in the
 * page's own state.
 */
const ConceptE = ({ switcher, tab }: { switcher: ReactNode; tab: string }) => {
  const { t, i18n } = useLingui();
  const [tasks, setTasks] = useState<DiagramTask[]>(sampleTasksInOrder);
  const [phases, setPhases] = useState(samplePhases);
  const [settings, setSettings] =
    useState<Record<string, Record<string, string>>>(sampleSettings);
  const [selected, setSelected] = useState<string | null>(null);
  const [made, setMade] = useState(0);
  const open = allOf(tasks).find((task) => task.id === selected);
  const onAdd = (kind: StepKindName, at: GraphInsertAt): void => {
    const id = `new${String(made)}`;
    const task: DiagramTask = {
      id,
      pointer: `/new/${String(made)}`,
      kind,
      label: i18n._(stepKinds[kind].add),
      detail: null,
      guarded: false,
      next: { kind: "continue" },
      scopes: [],
    };
    setMade(made + 1);
    setTasks(inserted(tasks, at, task));
    setSettings({ ...settings, [id]: newSettings[kind] });
    if (at.parent === null) {
      // It joins the phase of the step it goes before, or the last one's.
      const beside = tasks[at.index] ?? tasks.at(-1);
      setPhases(
        phases.map((phase) => {
          const index =
            beside === undefined ? -1 : phase.steps.indexOf(beside.id);
          if (index === -1) {
            return phase;
          }
          const place = tasks[at.index] === undefined ? index + 1 : index;
          return { ...phase, steps: phase.steps.toSpliced(place, 0, id) };
        })
      );
    }
    setSelected(id);
  };
  return (
    <ItemShell
      bar={<Bar status={<ConceptTabs tab={tab} />} switcher={switcher} />}
    >
      {tab === "overview" ? (
        <FlowOverview />
      ) : (
        <FlowCanvas label={t`Client onboarding`}>
          <FlowGraph
            onAdd={onAdd}
            onSelect={(task) => {
              setSelected(task.id === selected ? null : task.id);
            }}
            phases={phases}
            selected={selected}
            starts={starts}
            states={sampleRun}
            tasks={tasks}
          />
        </FlowCanvas>
      )}
      {tab === "overview" || open === undefined ? null : (
        <StepPanel
          onClose={() => {
            setSelected(null);
          }}
          onRemove={() => {
            setTasks(without(tasks, open.id));
            setPhases(
              phases.map((phase) => ({
                ...phase,
                steps: phase.steps.filter((id) => id !== open.id),
              }))
            );
            setSelected(null);
          }}
          onSetting={(key, value) => {
            setSettings({
              ...settings,
              [open.id]: { ...settings[open.id], [key]: value },
            });
          }}
          onTitle={(title) => {
            setTasks(
              changed(tasks, open.id, (task) => ({ ...task, label: title }))
            );
          }}
          settings={settings[open.id] ?? {}}
          state={sampleRun.get(open.id)}
          task={open}
        />
      )}
    </ItemShell>
  );
};

const ConceptPage = () => {
  const { c, tab } = Route.useSearch();
  const { t, i18n } = useLingui();
  const onAdd = (kind: keyof typeof stepKinds): void => {
    toast(i18n._(stepKinds[kind].add));
  };
  const switcher = <Switcher concept={c} />;
  if (c === "e") {
    return <ConceptE switcher={switcher} tab={tab ?? "canvas"} />;
  }
  if (c === "b") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <div {...stylex.props(styles.split)}>
          <BuilderChat />
          <FlowCanvas label={t`Client onboarding`}>
            <FlowPhases
              phases={samplePhases}
              starts={starts}
              states={sampleRun}
              tasks={sampleTasks}
            />
          </FlowCanvas>
        </div>
      </ItemShell>
    );
  }
  if (c === "d") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowWrap
            onAdd={onAdd}
            phases={samplePhases}
            starts={starts}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  if (c === "c") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowTree
            onAdd={onAdd}
            starts={starts}
            states={sampleRun}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  return (
    <ItemShell bar={<Bar switcher={switcher} />}>
      <FlowCanvas label={t`Client onboarding`}>
        <FlowSpine
          onAdd={onAdd}
          onStep={() => {
            // A step opens beside the canvas.
          }}
          starts={starts}
          states={sampleRun}
          tasks={sampleTasks}
        />
      </FlowCanvas>
    </ItemShell>
  );
};

export const Route = createFileRoute("/_shell/workflows/concept")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (search: Record<string, unknown>) => ({
    c: typeof search.c === "string" ? search.c : "a",
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
  }),
  component: ConceptPage,
});
