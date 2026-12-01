import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { SparklesIcon } from "@grasp-os/ui/lib/icons";
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { HubSpotLogo, MicrosoftLogo } from "../../connections/brand-logos.ts";
import { CardContext } from "./card-lab-context.tsx";
import { CardMeasures, CardTypeScale } from "./card-lab-measure.tsx";
import { Pill } from "./card-pill.tsx";
import { EndPill, FlowCard, StartCard } from "./flow-card.tsx";
import type { CardState, CardTreatment, FlowCardProps } from "./flow-card.tsx";
import { sampleContent } from "./sample-content.ts";
import { labSampleOf } from "./sample-lab.ts";
import type { LabSample, StepDetail } from "./sample-lab.ts";
import { scopeWordOf } from "./step-kinds.ts";

// The workflow card lab (`/workflows/concept?v=lab`): the canvas's own
// card (flow-card.tsx), laid out to choose how it looks before it goes
// everywhere, as the Inbox's card lab does. Every card here is the card
// the canvas draws, given the canvas's own sample steps, so what is
// chosen here is what the canvas shows. Each section is found by its id
// (`#types`, `#states`, `#pills`, `#type`, `#spacing`, `#stress`,
// `#context`, `#notes`). A temporary page: once the card is chosen, it goes.

const styles = stylex.create({
  board: {
    display: "flex",
    flexDirection: "column",
    gap: space["16"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "80rem",
    marginInline: "auto",
    paddingInline: { default: space["4"], [media.md]: space["8"] },
    paddingBlockStart: space["8"],
    // Room under the last section for the chat's bar at the page's foot.
    paddingBlockEnd: space["24"],
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    scrollMarginBlockStart: space["6"],
  },
  intro: { display: "flex", flexDirection: "column", gap: space["1"] },
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  // The cells: cards a canvas wide, as many across as fit.
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 20rem), 1fr))",
    gap: space["4"],
    alignItems: "start",
  },
  cell: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  // A card as wide as on the canvas.
  slot: { width: "100%", maxWidth: "20rem" },
  // A kind of step: its name, then its treatments side by side.
  kind: { display: "flex", flexDirection: "column", gap: space["3"] },
  // A table of pills: what each is for, before, after.
  pills: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "minmax(0, 12rem) minmax(0, 1fr) minmax(0, 1fr)",
    },
    columnGap: space["6"],
    rowGap: space["3"],
    alignItems: "center",
  },
  pillRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  notes: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
  },
  muted: { color: colors.mutedForeground },
});

/** A section of the board, found by its `id`. */
const Section = ({
  id,
  title,
  about,
  bar,
  children,
}: {
  id: string;
  title: string;
  about: string;
  bar?: ReactNode;
  children: ReactNode;
}) => (
  <section id={id} {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.intro)}>
      <Heading level={2} size="xs">
        {title}
      </Heading>
      <Text color="muted" size="sm">
        {about}
      </Text>
    </div>
    {bar === undefined ? null : <div {...stylex.props(styles.bar)}>{bar}</div>}
    {children}
  </section>
);

/** One cell: its caption over the card it shows. */
const Cell = ({
  caption,
  children,
}: {
  caption: string;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.cell)}>
    <Text color="muted" size="sm">
      {caption}
    </Text>
    <div {...stylex.props(styles.slot)}>{children}</div>
  </div>
);

/** A step of a sample, wherever it stands in its branches. */
const findTask = (
  tasks: readonly DiagramTask[],
  id: string
): DiagramTask | undefined =>
  tasks.find((task) => task.id === id) ??
  tasks
    .flatMap((task) => task.scopes.map((scope) => findTask(scope.tasks, id)))
    .find(Boolean);

/** A sample's step, or an action standing for it. */
const findStepOr = (sample: LabSample, id: string): DiagramTask =>
  findTask(sample.tasks, id) ?? {
    id,
    pointer: `/lab/${id}`,
    kind: "call",
    label: id,
    detail: null,
    guarded: false,
    next: { kind: "continue" },
    scopes: [],
  };

/** A pill's row: what it is for, before, after. */
const PillRow = ({
  name,
  before,
  after,
}: {
  name: string;
  before: ReactNode;
  after: ReactNode;
}) => (
  <>
    <Text size="sm">{name}</Text>
    <span {...stylex.props(styles.pillRow)}>{before}</span>
    <span {...stylex.props(styles.pillRow)}>{after}</span>
  </>
);

/** A card's props for a sample's step, as the canvas gives them. */
const usePropsOf = () => {
  const { t, i18n } = useLingui();
  const wayOf = (scope: DiagramScope): string =>
    scope.name ??
    (scope.kind === "else"
      ? t({ message: "Otherwise", context: "a workflow branch" })
      : i18n._(scopeWordOf(scope.kind)));
  return (
    sample: LabSample,
    id: string,
    change: Partial<FlowCardProps> & { detail?: StepDetail } = {}
  ): FlowCardProps | undefined => {
    const task = findTask(sample.tasks, id);
    if (task === undefined) {
      return undefined;
    }
    return {
      task,
      detail: sample.details[id],
      settings: sample.settings[id],
      agent: sample.agents?.[id],
      rule: sample.rules?.[id],
      ways: task.scopes.map((scope) => ({
        name: wayOf(scope),
        to: scope.tasks[0]?.label ?? "",
      })),
      content: sampleContent[sample.id]?.[id],
      run: undefined,
      compact: false,
      selected: false,
      onSelect: () => {
        // The lab's cards open nothing.
      },
      ...change,
    };
  };
};

/** The canvas's card, given its props. */
const Shown = ({ props }: { props: FlowCardProps | undefined }) =>
  props === undefined ? null : <FlowCard {...props} />;

/** The three treatments, by their switch's words. */
const useTreatments = () => {
  const { t } = useLingui();
  return [
    {
      value: "quiet",
      label: t({ message: "Quiet", context: "a card treatment" }),
    },
    {
      value: "tinted",
      label: t({ message: "Tinted", context: "a card treatment" }),
    },
    {
      value: "panel",
      label: t({ message: "With panel", context: "a card treatment" }),
    },
  ] as const satisfies readonly { value: CardTreatment; label: string }[];
};

/** One kind's card in a treatment: the canvas's card, or the start's or the end's own. */
const KindCard = ({
  own,
  props,
  starts,
  startsIn,
  treatment,
}: {
  own: "start" | "end" | undefined;
  props: FlowCardProps | undefined;
  starts: string;
  startsIn: string | undefined;
  treatment: CardTreatment;
}) => {
  const { t } = useLingui();
  if (own === "start") {
    return (
      <StartCard
        compact={false}
        content={sampleContent.long?.start}
        kind={
          startsIn ??
          t({ message: "Starts it", context: "a workflow's trigger" })
        }
        title={starts}
        treatment={treatment}
      />
    );
  }
  if (own === "end") {
    return (
      <EndPill
        title={t({ message: "Done", context: "where a workflow ends" })}
      />
    );
  }
  return <Shown props={props} />;
};

/** A: every kind of step, each in the treatments chosen. */
const TypesSection = ({ samples }: { samples: Samples }) => {
  const { t } = useLingui();
  const propsOf = usePropsOf();
  const treatments = useTreatments();
  const [shown, setShown] = useState<string>("all");
  const { long, complex, agent } = samples;
  const kinds: {
    name: string;
    note: string;
    /** Its card's props in a treatment; the start and the end draw their own. */
    propsFor?: (treatment: CardTreatment) => FlowCardProps | undefined;
    own?: "start" | "end";
    /** Only a kind whose tone says something has a tinted version: a thinking step, a decision. */
    tints?: boolean;
  }[] = [
    {
      name: t`Trigger`,
      note: t`The pane of light in its tile: what starts the workflow.`,
      own: "start",
    },
    {
      name: t`Action`,
      note: t`The app's own mark in its tile.`,
      propsFor: (treatment) => propsOf(complex, "read", { treatment }),
    },
    {
      name: t`AI step`,
      note: t`One model call: what it chose, how sure it was.`,
      propsFor: (treatment) => propsOf(long, "code", { treatment }),
      tints: true,
    },
    {
      name: t`Agent`,
      note: t`Always washed in the accent, its apps and model as pills.`,
      propsFor: (treatment) => propsOf(agent, "sort", { treatment }),
      tints: true,
    },
    {
      name: t`Condition`,
      note: t`Its rule on one row; at its foot each way and the step it goes to.`,
      propsFor: (treatment) => propsOf(long, "known", { treatment }),
      tints: true,
    },
    {
      name: t`Condition, only the ways' names`,
      note: t`The other way: only "If true" and "Otherwise" at its foot, the steps on its lines.`,
      propsFor: (treatment) =>
        propsOf(long, "known", { treatment, waysLook: "labels" }),
      tints: true,
    },
    {
      name: t`Approval`,
      note: t`A role's icon in its tile, the question under it; a named person shows their face (F).`,
      propsFor: (treatment) => propsOf(long, "cfo", { treatment }),
    },
    {
      name: t`Wait`,
      note: t`Only its head: a short card.`,
      propsFor: (treatment) => propsOf(long, "wait", { treatment }),
    },
    {
      name: t`Repeat`,
      note: t`It stands on a stack of cards.`,
      propsFor: (treatment) => propsOf(long, "lines", { treatment }),
    },
    {
      name: t`End`,
      note: t`A pill on the line, in every treatment.`,
      own: "end",
    },
  ];
  const visible = treatments.filter(
    (each) => shown === "all" || each.value === shown
  );
  return (
    <Section
      about={t`Each kind is known by its shape and treatment, not only its icon. Three treatments side by side: pick one per kind.`}
      bar={
        <ToggleGroup
          aria-label={t`Treatments shown`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              setShown(value);
            }
          }}
          size="sm"
          value={[shown]}
        >
          <ToggleGroupItem value="all">{t`All three`}</ToggleGroupItem>
          {treatments.map((each) => (
            <ToggleGroupItem key={each.value} value={each.value}>
              {each.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
      id="types"
      title={t`A · Kinds of step`}
    >
      {kinds.map((kind) => (
        <div key={kind.name} {...stylex.props(styles.kind)}>
          <div {...stylex.props(styles.intro)}>
            <Heading level={3} size="2xs">
              {kind.name}
            </Heading>
            <Text color="muted" size="sm">
              {kind.note}
            </Text>
          </div>
          <div {...stylex.props(styles.grid)}>
            {visible.map((each) => (
              <Cell caption={each.label} key={each.value}>
                {each.value === "tinted" && kind.tints !== true ? (
                  <Text color="muted" size="sm">
                    {t`No tinted version: a grey wash says nothing about this kind. Tints are for a thinking step and a decision.`}
                  </Text>
                ) : (
                  <KindCard
                    own={kind.own}
                    props={kind.propsFor?.(each.value)}
                    starts={long.starts}
                    startsIn={long.startsIn}
                    treatment={each.value}
                  />
                )}
              </Cell>
            ))}
          </div>
        </div>
      ))}
    </Section>
  );
};

/** B: every state, on an action's card and an agent's. */
const StatesSection = ({ samples }: { samples: Samples }) => {
  const { t } = useLingui();
  const propsOf = usePropsOf();
  const [which, setWhich] = useState("action");
  const [treatment, setTreatment] = useState<CardTreatment>("panel");
  const treatments = useTreatments();
  const states: { state: CardState | "hover"; label: string }[] = [
    { state: "draft", label: t`Not set up` },
    { state: "ready", label: t`Ready` },
    { state: "missing", label: t`Not connected` },
    { state: "selected", label: t`Selected` },
    { state: "hover", label: t`Hover: point at it` },
    { state: "running", label: t`Running` },
    { state: "done", label: t`Done, with its time` },
    { state: "waiting", label: t`Waiting on a person` },
    { state: "failed", label: t`Failed, with one line why` },
    { state: "skipped", label: t`Skipped` },
    { state: "readonly", label: t`Read only, in a run` },
    { state: "loading", label: t`Loading` },
  ];
  const [sample, id] =
    which === "agent" ? [samples.agent, "sort"] : [samples.long, "book"];
  return (
    <Section
      about={t`Quiet when nothing is wrong: a status only says what matters, in Damsko's status tones.`}
      bar={
        <>
          <ToggleGroup
            aria-label={t`Card`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                setWhich(value);
              }
            }}
            size="sm"
            value={[which]}
          >
            <ToggleGroupItem value="action">{t`Action`}</ToggleGroupItem>
            <ToggleGroupItem value="agent">{t`Agent`}</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            aria-label={t`Treatment`}
            onValueChange={(next) => {
              const [value] = next;
              const found = treatments.find((each) => each.value === value);
              if (found !== undefined) {
                setTreatment(found.value);
              }
            }}
            size="sm"
            value={[treatment]}
          >
            {treatments.map((each) => (
              <ToggleGroupItem key={each.value} value={each.value}>
                {each.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </>
      }
      id="states"
      title={t`B · States`}
    >
      <div {...stylex.props(styles.grid)}>
        {states.map(({ state, label }) => (
          <Cell caption={label} key={state}>
            <Shown
              props={propsOf(sample, id, {
                treatment,
                ...(state === "hover" ? {} : { state }),
                ...(state === "missing"
                  ? { detail: { ...sample.details[id], missing: true } }
                  : {}),
              })}
            />
          </Cell>
        ))}
      </div>
    </Section>
  );
};

/** C: the pills a card carries, as they were and as they are now. */
const PillsSection = () => {
  const { t } = useLingui();
  const amount = t`€1,240.00`;
  const rows: { name: string; before: ReactNode; after: ReactNode }[] = [
    {
      name: t`Value`,
      before: (
        <Badge size="sm" variant="secondary">
          {t`Amount`} {amount}
        </Badge>
      ),
      after: <Pill value={amount}>{t`Amount`}</Pill>,
    },
    {
      name: t`App`,
      before: (
        <Badge size="sm" variant="secondary">
          HubSpot
        </Badge>
      ),
      after: <Pill lead={{ logo: HubSpotLogo, name: "HubSpot" }}>HubSpot</Pill>,
    },
    {
      name: t`Person`,
      before: (
        <Badge size="sm" variant="secondary">
          Sanne de Wit
        </Badge>
      ),
      after: <Pill lead={{ person: "Sanne de Wit" }}>Sanne de Wit</Pill>,
    },
    {
      name: t`Rule`,
      before: (
        <Badge size="sm" variant="warning">
          {t({ message: "If", context: "a condition's first rule" })}
        </Badge>
      ),
      after: (
        <span {...stylex.props(styles.pillRow)}>
          <Pill tone="warning">
            {t({ message: "If", context: "a condition's first rule" })}
          </Pill>
          <Pill tone="warning">
            {t({ message: "And", context: "a condition's next rule" })}
          </Pill>
        </span>
      ),
    },
    {
      name: t`Model`,
      before: (
        <Badge size="sm" variant="secondary">
          Claude Haiku
        </Badge>
      ),
      after: <Pill lead={{ icon: SparklesIcon }}>Claude Haiku</Pill>,
    },
    {
      name: t`Status`,
      before: <Badge variant="success">{t`✓ 318 ms`}</Badge>,
      after: (
        <span {...stylex.props(styles.pillRow)}>
          <Pill tone="success">{t`✓ 318 ms`}</Pill>
          <Pill tone="warning">{t`Not connected`}</Pill>
          <Pill>{t`3 ways`}</Pill>
        </span>
      ),
    },
    {
      name: t`App, the suite`,
      before: (
        <Badge size="sm" variant="secondary">
          Outlook
        </Badge>
      ),
      after: (
        <Pill lead={{ logo: MicrosoftLogo, name: "Outlook" }}>Outlook</Pill>
      ),
    },
  ];
  return (
    <Section
      about={t`One pill, three uses: a value (a quiet label, the value bolder), led by a mark or a face, or a status tone. A flat tint, no edge; the mark concentric with the round end.`}
      id="pills"
      title={t`C · Pills`}
    >
      <Card>
        <div {...stylex.props(styles.pills)}>
          <Text color="muted" size="sm" weight="medium">
            {t({
              message: "Used for",
              context: "the pills table: what a pill is for",
            })}
          </Text>
          <Text color="muted" size="sm" weight="medium">
            {t`Before`}
          </Text>
          <Text color="muted" size="sm" weight="medium">
            {t`After`}
          </Text>
          {rows.map((row) => (
            <PillRow key={row.name} {...row} />
          ))}
        </div>
      </Card>
    </Section>
  );
};

/** F: what a card must take: long words, no logo, nothing yet, many things. */
const StressSection = ({ samples }: { samples: Samples }) => {
  const { t } = useLingui();
  const propsOf = usePropsOf();
  const { long, complex } = samples;
  const longTitle = t`Check the supplier's payment terms against the framework agreement`;
  const cells: { caption: string; props: FlowCardProps | undefined }[] = [
    {
      caption: t`A long name, cut after two lines`,
      props: propsOf(long, "book", {
        task: { ...findStepOr(long, "book"), label: longTitle },
      }),
    },
    {
      caption: t`A named person approves: their face`,
      props: propsOf(long, "cfo", {
        detail: { who: "Sanne de Wit", person: "Sanne de Wit" },
      }),
    },
    {
      caption: t`A long app name`,
      props: propsOf(long, "book", {
        detail: {
          app: { name: "Exact Online Boekhouding Nederland", brand: null },
        },
      }),
    },
    {
      caption: t`No mark for the app: its initials`,
      props: propsOf(complex, "pay", { state: "ready" }),
    },
    {
      caption: t`Long Dutch words`,
      props: propsOf(long, "budget", {
        task: {
          ...findStepOr(long, "budget"),
          // A Dutch word on purpose, in every language: the longest a card meets.
          label: "Leveranciersbetalingsvoorwaardencontrole",
        },
      }),
    },
    {
      caption: t`Nothing in it yet`,
      props: propsOf(long, "post", { content: undefined, settings: {} }),
    },
    {
      caption: t`A repeat over no items`,
      props: propsOf(long, "lines", {
        state: "done",
        run: { state: "reached", done: 0, total: 0 },
      }),
    },
    {
      caption: t`Many values`,
      props: propsOf(complex, "label", {
        content: {
          kind: "facts",
          facts: [
            { label: t`Carrier`, value: "PostNL" },
            { label: t`Tracking`, value: "3SNOOR104821" },
            { label: t`Weight`, value: t`2.4 kg` },
            { label: t`Parcels`, value: "2" },
            { label: t`Insured`, value: t`Yes` },
          ],
        },
      }),
    },
    {
      caption: t`Sendcloud, VIES and Mollie: initials too`,
      props: propsOf(long, "vat", { state: "missing" }),
    },
  ];
  return (
    <Section
      about={t`Short and long, no logo, nothing yet, none and many: the card keeps its shape.`}
      id="stress"
      title={t`F · Content under stress`}
    >
      <div {...stylex.props(styles.grid)}>
        {cells.map((cell) => (
          <Cell caption={cell.caption} key={cell.caption}>
            <Shown props={cell.props} />
          </Cell>
        ))}
      </div>
    </Section>
  );
};

/** G: the compact card beside the full one. */
const CompactSection = ({ samples }: { samples: Samples }) => {
  const { t } = useLingui();
  const propsOf = usePropsOf();
  return (
    <Section
      about={t`Compact keeps only the head, for a long workflow; full shows what it holds. Below, on the canvas with its line.`}
      id="context"
      title={t`G · Compact, full, and on the canvas`}
    >
      <div {...stylex.props(styles.grid)}>
        <Cell caption={t`Compact`}>
          <Shown props={propsOf(samples.long, "fields", { compact: true })} />
        </Cell>
        <Cell caption={t`Full`}>
          <Shown props={propsOf(samples.long, "fields")} />
        </Cell>
      </div>
      <CardContext sample={samples.long} />
    </Section>
  );
};

/** A list of short notes. */
const List = ({ items }: { items: readonly string[] }) => (
  <ul {...stylex.props(styles.notes)}>
    {items.map((item) => (
      <li key={item}>
        <Text size="sm">{item}</Text>
      </li>
    ))}
  </ul>
);

/** The notes: what was chosen and why, what to ask, what Damsko should own. */
const NotesSection = () => {
  const { t } = useLingui();
  const chosen = [
    t`One card for every kind: Damsko's Item, the mark centred on the whole block of words.`,
    t`Four text styles: the name, the words, the pills', and a rule's fields in mono.`,
    t`One pill, taken from the Inbox: a value, a mark or face leading it, or a status tone.`,
    t`A status only when something is worth saying, beside the quiet line, never pushed to the edge.`,
    t`Each kind known by its shape: the agent washed, the repeat stacked, the ways at the foot, the wait short, the end a pill.`,
  ];
  const questions = [
    t`Which treatment per kind: quiet, tinted or with a panel?`,
    t`Should an AI step be washed like an agent, or stay white?`,
    t`Do the ways belong at the condition's foot, or only on its lines?`,
  ];
  const requests = [
    t`Badge: a lead mark or face concentric with its round end, and the optical end padding (port from grasplabs/ui and the Inbox's pill).`,
    t`Badge: a value slot, a quiet key and a bolder value.`,
    t`Item: a tone, a wash of a status colour over the card's ground.`,
    t`Item: a dashed edge for something not set up yet.`,
    t`Row list (port from grasplabs/ui): a card's rows of inputs and outputs, 44px, actions under the pointer.`,
    t`Filter builder (port from grasplabs/ui): a condition's rule, field, how it compares, value.`,
    t`Brand marks for Exact, Mollie, Sendcloud and VIES.`,
  ];
  return (
    <Section
      about={t`What the board chose, what to decide, and what Damsko should own.`}
      id="notes"
      title={t`Notes`}
    >
      <div {...stylex.props(styles.grid)}>
        <Card>
          <Heading level={3} size="2xs">
            {t`Chosen`}
          </Heading>
          <List items={chosen} />
        </Card>
        <Card>
          <Heading level={3} size="2xs">
            {t`To decide`}
          </Heading>
          <List items={questions} />
        </Card>
        <Card>
          <Heading level={3} size="2xs">
            {t`Damsko requests`}
          </Heading>
          <List items={requests} />
        </Card>
      </div>
    </Section>
  );
};

interface Samples {
  long: LabSample;
  complex: LabSample;
  agent: LabSample;
}

/** The workflow card lab. */
export const CardLab = () => {
  const { t } = useLingui();
  const propsOf = usePropsOf();
  const samples: Samples = {
    long: labSampleOf("long"),
    complex: labSampleOf("complex"),
    agent: labSampleOf("big-email-agent"),
  };
  return (
    <div {...stylex.props(styles.board)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={1} size="lg">
          {t`Workflow card lab`}
        </Heading>
        <Text color="muted">
          {t`The canvas's own card, in every kind, state and size, to choose how it looks.`}
        </Text>
      </div>
      <TypesSection samples={samples} />
      <StatesSection samples={samples} />
      <PillsSection />
      <Section
        about={t`Every text style on a card, measured in the page.`}
        id="type"
        title={t`D · Type`}
      >
        <CardTypeScale props={propsOf(samples.long, "known")} />
      </Section>
      <Section
        about={t`Padding, the tile, the gaps and the socket, measured; the mark centred on its words.`}
        id="spacing"
        title={t`E · Spacing and alignment`}
      >
        <CardMeasures
          cards={[
            propsOf(samples.long, "book"),
            propsOf(samples.long, "cfo"),
            propsOf(samples.long, "fields", { compact: true }),
          ]}
        />
      </Section>
      <StressSection samples={samples} />
      <CompactSection samples={samples} />
      <NotesSection />
    </div>
  );
};
