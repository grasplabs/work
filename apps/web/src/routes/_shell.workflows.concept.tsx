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
import { Stepper } from "@grasp-os/ui/components/stepper";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { PlayIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { chatPresence } from "../chat/chat-presence.ts";
import { formatNumber, formatPercent } from "../format.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { FlowCanvas } from "../workflows/canvas/flow-canvas.tsx";
import type { Collision } from "../workflows/canvas/flow-check.ts";
import { FlowGraph, useEdgesOf } from "../workflows/canvas/flow-graph.tsx";
import type {
  GraphInsertAt,
  PhaseBand,
  PhaseLook,
} from "../workflows/canvas/flow-graph.tsx";
import { chooseLayout, FlowLab } from "../workflows/canvas/flow-lab.tsx";
import type { Chosen } from "../workflows/canvas/flow-lab.tsx";
import type { LayoutName } from "../workflows/canvas/flow-layouts.ts";
import { FlowOverview } from "../workflows/canvas/flow-overview.tsx";
import type { FlowPhase } from "../workflows/canvas/flow-phases.tsx";
import { FlowPhases } from "../workflows/canvas/flow-phases.tsx";
import { FlowSpine } from "../workflows/canvas/flow-spine.tsx";
import { FlowTree } from "../workflows/canvas/flow-tree.tsx";
import {
  FlowViewport,
  useFlowView,
} from "../workflows/canvas/flow-viewport.tsx";
import type { FlowView } from "../workflows/canvas/flow-viewport.tsx";
import { FlowWrap } from "../workflows/canvas/flow-wrap.tsx";
import { labSampleOf, labSamples } from "../workflows/canvas/sample-lab.ts";
import {
  samplePhases,
  sampleRun,
  sampleSettings,
  sampleTasks,
} from "../workflows/canvas/sample.ts";
import { stepKinds } from "../workflows/canvas/step-kinds.ts";
import type { StepKindName } from "../workflows/canvas/step-kinds.ts";
import { StepPanel } from "../workflows/canvas/step-panel.tsx";

// Concepts for the workflow canvas (concept/workflow-canvas only, never
// merged): one sample workflow drawn after Ruben's references, a concept
// a letter (`?c=a`), to choose from.

const styles = stylex.create({
  // Concept E's views in the bar: room for the fold's button at least.
  views: { minWidth: "8.5rem", flexShrink: 0 },
  // The lab's switches over its readout.
  lab: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
  // Concept E's controls over its canvas: how phases show, and the filter.
  controls: { display: "flex", alignItems: "center", gap: space["3"] },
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
const ConceptTabs = ({ tab, look }: { tab: string; look: string }) => {
  const { t } = useLingui();
  return (
    // Never narrower than its folded button: Damsko's fold lets that
    // button's words wrap where the bar squeezes the nav (proposed to
    // Damsko: `nowrap` on the fold's button, and the box no narrower).
    <TabsNav aria-label={t`Workflow`} style={styles.views}>
      <TabsLink asChild current={tab !== "overview"}>
        <Link search={{ c: "e", p: Number(look) }} to="/workflows/concept">
          {t`Canvas`}
        </Link>
      </TabsLink>
      <TabsLink asChild current={tab === "overview"}>
        <Link
          search={{ c: "e", p: Number(look), tab: "overview" }}
          to="/workflows/concept"
        >
          {t`Overview`}
        </Link>
      </TabsLink>
    </TabsNav>
  );
};

/** The looks drawn in the drawing itself; the others stand over the canvas. */
const drawnLooks: ReadonlyMap<string, PhaseLook> = new Map([
  ["1", "strip"],
  ["2", "lanes"],
]);

/** The four ways concept E shows its phases, to compare. */
const phaseLooks = ["1", "2", "3", "4"] as const;

/** Which phase look shows: a strip of names over the steps, lanes behind them, a filter over the canvas, or steps at its foot. */
const PhaseLookSwitch = ({ look }: { look: string }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const names: Record<(typeof phaseLooks)[number], string> = {
    "1": t`Strip`,
    "2": t`Lanes`,
    "3": t`Filter`,
    "4": t`Steps`,
  };
  return (
    <ToggleGroup
      aria-label={t`How phases show`}
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          void navigate({
            to: "/workflows/concept",
            search: { c: "e", p: Number(value) },
          });
        }
      }}
      size="sm"
      value={[look]}
    >
      {phaseLooks.map((each) => (
        <ToggleGroupItem key={each} value={each}>
          {names[each]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** The phase at the middle of the view, by where its steps stand. */
const phaseAtCentre = (bands: readonly PhaseBand[], flow: FlowView): number => {
  const width = flow.room?.clientWidth ?? 0;
  const x = (width / 2 - flow.view.x) / flow.view.scale;
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [at, band] of bands.entries()) {
    const away =
      x < band.left ? band.left - x : Math.max(0, x - band.left - band.width);
    if (away < distance) {
      distance = away;
      best = at;
    }
  }
  return best;
};

/** What the layout lab's address asks for. */
interface LabSearch {
  l?: string;
  s?: string;
  w?: number;
  k?: number;
}

const layoutNames = [
  "spine",
  "rows",
  "wrap",
  "down",
  "columns",
  "auto",
] as const;

/** A layout the address names; Auto when it names none; none for `line`, concept E as round 2 left it. */
const layoutOf = (
  value: string | undefined
): LayoutName | "auto" | undefined =>
  value === "line"
    ? undefined
    : (layoutNames.find((name) => name === value) ?? "auto");

/** The lab's switches: the layout, the sample, serpentine rows, and what Auto chose. */
const LabControls = ({
  lab,
  chosen,
  collisions,
}: {
  lab: LabSearch;
  chosen: Chosen | undefined;
  /** What the drawn canvas's check found; null with no layout chosen. */
  collisions: number | null;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const go = (change: LabSearch): void => {
    void navigate({
      to: "/workflows/concept",
      search: (held) => ({ ...held, c: "e", ...change }),
    });
  };
  const names: Record<(typeof layoutNames)[number] | "none", string> = {
    none: t`Line`,
    spine: t`Spine`,
    rows: t`Phase rows`,
    wrap: t`Fit wrap`,
    down: t`Structure down`,
    columns: t`Phase columns`,
    auto: t`Auto`,
  };
  const score = chosen?.score;
  return (
    <span {...stylex.props(styles.lab)}>
      <span {...stylex.props(styles.controls)}>
        <ToggleGroup
          aria-label={t`Layout`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              go({ l: value === "auto" ? undefined : value });
            }
          }}
          size="sm"
          value={[lab.l === "line" ? "line" : (lab.l ?? "auto")]}
        >
          {(["none", ...layoutNames] as const).map((name) => (
            <ToggleGroupItem key={name} value={name === "none" ? "line" : name}>
              {names[name]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ToggleGroup
          aria-label={t`Sample`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              go({ s: value });
            }
          }}
          size="sm"
          value={[lab.s ?? "onboarding"]}
        >
          {labSamples.map((each) => (
            <ToggleGroupItem key={each.id} value={each.id}>
              {each.name}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Toggle
          onPressedChange={(pressed) => {
            go({ w: pressed ? 1 : undefined });
          }}
          pressed={lab.w === 1}
          size="sm"
        >
          {t`Serpentine`}
        </Toggle>
        <ToggleGroup
          aria-label={t`Card`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              go({ k: Number(value) });
            }
          }}
          size="sm"
          value={[String(lab.k ?? 2)]}
        >
          <ToggleGroupItem value="1">{t`Plain card`}</ToggleGroupItem>
          <ToggleGroupItem value="2">{t`Rich card`}</ToggleGroupItem>
        </ToggleGroup>
      </span>
      {collisions === null ? null : (
        <Badge variant={collisions === 0 ? "success" : "destructive"}>
          {t`${plural(collisions, { one: "# collision", other: "# collisions" })}`}
        </Badge>
      )}
      {chosen === undefined || score === undefined ? null : (
        <Text color="muted" size="sm">
          {t`${names[chosen.name]} · fits at ${formatPercent(score.zoom)} · ${score.crossings} crossings · ${score.turns} turns · ${formatNumber(score.length)} px of line`}
        </Text>
      )}
    </span>
  );
};

/** The lab's layout for the room, placed, and the whole workflow fitted as it changes. */
const useLab = (
  lab: LabSearch,
  tasks: readonly DiagramTask[],
  phases: readonly FlowPhase[],
  flow: FlowView,
  /** A step is open beside the canvas: the layout keeps the room it had. */
  inspecting: boolean
) => {
  const edgesOf = useEdgesOf();
  const layout = layoutOf(lab.l);
  // The room less the controls over its top, held while a step is open,
  // so opening one never lays the workflow out again under the pointer.
  const now = {
    width: flow.size.width,
    height: flow.size.height - flow.inset,
  };
  const [room, setRoom] = useState(now);
  if (!inspecting && (room.width !== now.width || room.height !== now.height)) {
    setRoom(now);
  }
  const edges = edgesOf(tasks);
  const chosen =
    layout === undefined
      ? undefined
      : chooseLayout(layout, tasks, phases, edges, room, lab.w === 1);
  // A new layout, sample or room: the whole workflow in view.
  const fitKey = `${lab.l ?? ""}|${lab.s ?? ""}|${String(lab.w)}|${chosen?.name ?? ""}|${String(chosen?.placement.width ?? 0)}`;
  // The latest `fit`, so only a new layout fits again: never a pan, a
  // zoom, or the controls wrapping beside an opened step.
  const fitNow = useRef(flow.fit);
  useEffect(() => {
    fitNow.current = flow.fit;
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // Concept E as round 2 left it keeps its own first view.
      if (fitKey.startsWith("line|")) {
        return;
      }
      fitNow.current();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [fitKey]);
  return { layout, edges, chosen };
};

/**
 * Concept E: concept A's line, drawn with Damsko's parts, its lines
 * joined card to card, on a ground that pans and zooms freely; its
 * phases in one of four looks (`?p=`); a step opening beside it to
 * change; and an Overview that explains the workflow to someone opening
 * it. Changes stay in the page's own state.
 */
const ConceptE = ({
  switcher,
  tab,
  look,
  lab,
}: {
  switcher: ReactNode;
  tab: string;
  look: string;
  lab: LabSearch;
}) => {
  const { t, i18n } = useLingui();
  const flow = useFlowView();
  const sample = labSampleOf(lab.s);
  const [tasks, setTasks] = useState<DiagramTask[]>(sample.tasks);
  const [phases, setPhases] = useState<FlowPhase[]>(sample.phases);
  const [settings, setSettings] =
    useState<Record<string, Record<string, string>>>(sampleSettings);
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [bands, setBands] = useState<readonly PhaseBand[]>([]);
  const [made, setMade] = useState(0);
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);
  const open = allOf(tasks).find((task) => task.id === selected);
  const { layout, edges, chosen } = useLab(
    lab,
    tasks,
    phases,
    flow,
    selected !== null
  );
  const onSelectStep = (task: DiagramTask): void => {
    const next = task.id === selected ? null : task.id;
    setSelected(next);
    if (next !== null) {
      // Once the panel has taken its room, the step stands in view.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          flow.reveal(`[data-node="${CSS.escape(next)}"]`);
        });
      });
    }
  };
  // In bands' order, which is the phases' own.
  const ordered = phases.flatMap(
    (phase) => bands.find((band) => band.id === phase.id) ?? []
  );
  const showPhase = (id: string | null): void => {
    const band = ordered.find((each) => each.id === id);
    if (band === undefined) {
      flow.fit();
      return;
    }
    flow.fitBox(band);
  };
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
  const filter =
    look === "3" ? (
      <ToggleGroup
        aria-label={t`Phase`}
        onValueChange={(next) => {
          const [value] = next;
          const picked = value === undefined || value === "all" ? null : value;
          setFocus(picked);
          showPhase(picked);
        }}
        size="sm"
        value={[focus ?? "all"]}
      >
        <ToggleGroupItem value="all">{t`All phases`}</ToggleGroupItem>
        {phases.map((phase) => (
          <ToggleGroupItem key={phase.id} value={phase.id}>
            {phase.title}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    ) : null;
  const rail =
    look === "4" && ordered.length > 0 ? (
      <Stepper
        aria-label={t`Phases`}
        onValueChange={(index) => {
          showPhase(ordered[index]?.id ?? null);
        }}
        reached={ordered.length - 1}
        steps={phases.map((phase) => ({ label: phase.title }))}
        value={phaseAtCentre(ordered, flow)}
      />
    ) : undefined;
  return (
    <ItemShell
      bar={
        <Bar
          status={<ConceptTabs look={look} tab={tab} />}
          switcher={switcher}
        />
      }
    >
      {tab === "overview" ? (
        <FlowOverview />
      ) : (
        <FlowViewport
          flow={flow}
          foot={rail}
          label={sample.name}
          top={
            <span {...stylex.props(styles.controls)}>
              <LabControls
                chosen={chosen}
                collisions={layout === undefined ? null : collisions.length}
                lab={lab}
              />
              {layout === undefined ? <PhaseLookSwitch look={look} /> : null}
              {layout === undefined ? filter : null}
            </span>
          }
        >
          {chosen === undefined ? null : (
            <FlowLab
              card={lab.k ?? 2}
              layout={chosen.name}
              scale={flow.view.scale}
              details={sample.details}
              edges={edges}
              onCheck={setCollisions}
              onAdd={onAdd}
              onSelect={onSelectStep}
              phases={phases}
              placement={chosen.placement}
              selected={selected}
              starts={sample.starts}
              tasks={tasks}
            />
          )}
          {chosen === undefined ? (
            <FlowGraph
              focus={look === "3" ? focus : null}
              look={drawnLooks.get(look) ?? "none"}
              onAdd={onAdd}
              onBands={setBands}
              onSelect={onSelectStep}
              phases={phases}
              selected={selected}
              starts={sample.starts}
              tasks={tasks}
            />
          ) : null}
        </FlowViewport>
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
  const { c, tab, p, l, s, w, k } = Route.useSearch();
  const { t, i18n } = useLingui();
  const onAdd = (kind: keyof typeof stepKinds): void => {
    toast(i18n._(stepKinds[kind].add));
  };
  const switcher = <Switcher concept={c} />;
  if (c === "e") {
    return (
      <ConceptE
        key={s ?? "onboarding"}
        lab={{ l, s, w, k }}
        look={String(p ?? 1)}
        switcher={switcher}
        tab={tab ?? "canvas"}
      />
    );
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
    // A number, as the router reads `?p=3`.
    ...(typeof search.p === "number" ? { p: search.p } : {}),
    // The layout lab: which layout, which sample, serpentine rows, which card.
    ...(typeof search.l === "string" ? { l: search.l } : {}),
    ...(typeof search.s === "string" ? { s: search.s } : {}),
    ...(typeof search.w === "number" ? { w: search.w } : {}),
    ...(typeof search.k === "number" ? { k: search.k } : {}),
  }),
  component: ConceptPage,
});
