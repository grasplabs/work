import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
  SidePanelSectionAdd,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Switch } from "@grasp-os/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  BellIcon,
  BrainIcon,
  CircleIcon,
  CalendarIcon,
  FileIcon,
  FolderIcon,
  HashIcon,
  HistoryIcon,
  Icon,
  ListIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  TypeIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import {
  GmailLogo,
  GraspLogo,
  MistralLogo,
} from "../../connections/brand-logos.ts";
import { AgentCard } from "../canvas/agent-card.tsx";
import { useInvoiceReader } from "../canvas/agent-family.tsx";
import { Orb, orbHues, orbs } from "../canvas/orbs.tsx";
import type { OrbHue, OrbId } from "../canvas/orbs.tsx";
import {
  ModelPicker,
  providerLogo,
  useModels,
} from "../canvas/step-editor.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { StepHead } from "./step-head.tsx";

// The agent step's setup panel, three ways (concept/workflow-nodes only).
// The old one stacked nine flat sections under one big orb: a look picker
// that took a third of the panel, the description twice, a text button on
// every title. Each direction here keeps one head (a small orb that opens
// its look, the name, one line that is also where it is edited) and puts
// the rest in one calm shape:
//
// A, Properties: Linear's way. One list of facts (model, thinking, sources,
//    tools, fields, runs), each opening in place; the instructions are the
//    body under it.
// B, Tabs: the same head over Damsko's panel views: Setup, Access, Test,
//    Runs. Each view holds one or two things.
// C, Brief: the instructions are the panel. What it may read and use, and
//    what it returns, are quiet chips under the words, each its own popover.
//
// Lists show plain icons (a mono model mark); real logos stay on the canvas.

const styles = stylex.create({
  // The look popover: the two pickers, a little room between them.
  look: { display: "flex", flexDirection: "column", gap: space["3"] },
  // C's chips: one row that wraps.
  chips: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  // C's brief: the words take the panel's room.
  brief: { display: "flex", flexDirection: "column", gap: space["3"] },
  // A mark and its name, the gap an icon keeps from its words.
  mark: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  // D: a view's sections stand in the panel's own column, its gaps theirs.
  // Only the shown view is in the page (Tabs keep no other mounted).
  view: { display: "contents" },
  // D's run, step by step: the step's logo and name, then where in the run
  // it ran, as a span on a quiet track.
  stepName: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    maxWidth: "10rem",
  },
  track: {
    position: "relative",
    display: "block",
    width: "100%",
    minWidth: "3.5rem",
    height: space["2"],
    borderRadius: radius.full,
    backgroundColor: colors.muted,
  },
  span: (start: string, width: string) => ({
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: start,
    width,
    borderRadius: radius.full,
    backgroundColor: colors.borderStrongColor,
  }),
  spanSlow: { backgroundColor: colors.warning },
  // A row's detail: its rows, then its add.
  detail: { display: "flex", flexDirection: "column", gap: space["1"] },
});

/** A thing in a list: what it is, a line, and a word at its end. */
interface Row {
  id: string;
  icon: IconData;
  name: string;
  line?: string;
  detail?: string;
}

/** The step as one person sets it up: the state every direction shares. */
const useAgent = () => {
  const { t } = useLingui();
  const spec = useInvoiceReader();
  const models = useModels();
  const [name, setName] = useState(spec.name);
  const [purpose, setPurpose] = useState(spec.purpose);
  const [orb, setOrb] = useState<OrbId>(spec.orb);
  const [hue, setHue] = useState<OrbHue>(spec.hue);
  const [model, setModel] = useState("mistral-small");
  const [thinking, setThinking] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [instructions, setInstructions] = useState(
    t`Read the invoice that came in. Take the supplier as it is written on the invoice, the total including VAT and the VAT itself. If a number is unclear, leave the field empty and say why.`
  );
  const sources: Row[] = [
    {
      id: "invoice",
      icon: FileIcon,
      name: "factuur-0412.pdf",
      line: t`The invoice of this run`,
    },
    {
      id: "folder",
      icon: FolderIcon,
      name: t`Purchase invoices 2026`,
      line: t`SharePoint folder · 412 files`,
    },
  ];
  const tools: Row[] = [
    {
      id: "exact",
      icon: WrenchIcon,
      name: t`Look up a supplier`,
      line: "Exact",
    },
    {
      id: "outlook",
      icon: WrenchIcon,
      name: t`Reply to an email`,
      line: "Outlook",
      detail: t`Asks first`,
    },
  ];
  const fields: Row[] = [
    { id: "supplier", icon: TypeIcon, name: t`Supplier`, detail: t`Text` },
    { id: "total", icon: HashIcon, name: t`Total`, detail: t`Amount` },
    { id: "vat", icon: HashIcon, name: t`VAT`, detail: t`Amount` },
    { id: "date", icon: CalendarIcon, name: t`Invoice date`, detail: t`Date` },
  ];
  const current = models.find((each) => each.id === model) ?? models[0];
  return {
    spec: { ...spec, name, purpose, orb, hue },
    name,
    setName,
    purpose,
    setPurpose,
    orb,
    setOrb,
    hue,
    setHue,
    model,
    setModel,
    thinking,
    setThinking,
    modelOpen,
    setModelOpen,
    instructions,
    setInstructions,
    sources,
    tools,
    fields,
    current,
  };
};

type Agent = ReturnType<typeof useAgent>;

/** The orb, small, as a button: it opens the look (orb and colour). */
const Look = ({
  agent,
  label,
  variant = "ghost",
}: {
  agent: Agent;
  label?: string;
  variant?: "ghost" | "secondary";
}) => {
  const { t, i18n } = useLingui();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button aria-label={t`Change the look`} size="xs" variant={variant}>
          <Orb hue={agent.hue} orb={agent.orb} size="sm" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <PopoverHeader>
          <PopoverTitle>{t`Look`}</PopoverTitle>
        </PopoverHeader>
        <div {...stylex.props(styles.look)}>
          <ToggleGroup
            fullWidth
            aria-label={t`Orb`}
            onValueChange={(next) => {
              const found = orbs.find((each) => each.id === next[0]);
              if (found !== undefined) {
                agent.setOrb(found.id);
              }
            }}
            size="sm"
            value={[agent.orb]}
          >
            {orbs.map((each) => (
              <ToggleGroupItem
                aria-label={i18n._(each.name)}
                key={each.id}
                value={each.id}
              >
                <Orb hue={agent.hue} orb={each.id} size="sm" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <ToggleGroup
            fullWidth
            aria-label={t`Colour`}
            onValueChange={(next) => {
              const found = orbHues.find((each) => each.id === next[0]);
              if (found !== undefined) {
                agent.setHue(found.id);
              }
            }}
            size="sm"
            value={[agent.hue]}
          >
            {orbHues.map((each) => (
              <ToggleGroupItem
                aria-label={i18n._(each.name)}
                key={each.id}
                value={each.id}
              >
                <Orb hue={each.id} orb={agent.orb} size="sm" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </PopoverContent>
    </Popover>
  );
};

/** The look in words: its orb and its colour ("Door, mint"). */
const useLookName = (agent: Agent): string => {
  const { i18n } = useLingui();
  const orb = orbs.find((each) => each.id === agent.orb);
  const hue = orbHues.find((each) => each.id === agent.hue);
  return [orb, hue]
    .flatMap((each) => (each === undefined ? [] : [i18n._(each.name)]))
    .join(" · ");
};

/** The head every direction shares: the bar's Test, the name, its one line. No big orb over it: the look is a row, a view or a chip below. */
const Head = ({
  agent,
  onClose,
  views,
}: {
  agent: Agent;
  onClose: () => void;
  views?: Parameters<typeof SidePanelHeader>[0]["views"];
}) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      actions={
        <Button size="sm" variant="outline">
          <Icon icon={PlayIcon} />
          {t({ message: "Test", context: "run a workflow step once" })}
        </Button>
      }
      description={
        <InlineEdit
          aria-label={t`What it does`}
          onSubmit={(next) => {
            agent.setPurpose(next);
          }}
          value={agent.purpose}
        />
      }
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: agent.setName }}
      title={agent.name}
      views={views}
    />
  );
};

/** A plain list of rows. */
const Rows = ({ rows, label }: { rows: readonly Row[]; label: string }) => (
  <ItemGroup aria-label={label}>
    {rows.map((row) => (
      <Item key={row.id} size="sm">
        <ItemMedia variant="icon">
          <Icon icon={row.icon} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{row.name}</ItemTitle>
          {row.line === undefined ? null : (
            <ItemDescription>{row.line}</ItemDescription>
          )}
        </ItemContent>
        {row.detail === undefined ? null : (
          <ItemDetail>{row.detail}</ItemDetail>
        )}
      </Item>
    ))}
  </ItemGroup>
);

/** The model, as a list shows it: a mono mark and its name. */
const ModelValue = ({ agent }: { agent: Agent }) =>
  agent.current === undefined ? null : (
    <span {...stylex.props(styles.mark)}>
      <BrandIcon
        decorative
        logo={providerLogo[agent.current.provider].logo}
        name={providerLogo[agent.current.provider].name}
        size="xs"
        tile={false}
      />
      {agent.current.name}
    </span>
  );

/** The last runs, each with how it went. */
const Runs = () => {
  const { t } = useLingui();
  const runs = [
    { id: "r1", when: t`Today, 14:02`, ok: true, took: "1,2 s" },
    { id: "r2", when: t`Today, 11:47`, ok: true, took: "1,4 s" },
    { id: "r3", when: t`Yesterday, 16:30`, ok: false, took: "0,6 s" },
  ];
  return (
    <ItemGroup aria-label={t`Last runs`}>
      {runs.map((run) => (
        <Item key={run.id} size="xs">
          <ItemContent>
            <ItemTitle>{run.when}</ItemTitle>
          </ItemContent>
          <ItemDetail>{run.took}</ItemDetail>
          <ItemActions>
            {run.ok ? (
              <Badge size="sm" variant="success">{t`Done`}</Badge>
            ) : (
              <Badge size="sm" variant="destructive">{t`Failed`}</Badge>
            )}
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
};

/** A row's detail in A: its rows, then the one way to add. */
const Detail = ({
  rows,
  label,
  add,
}: {
  rows: readonly Row[];
  label: string;
  add: string;
}) => (
  <div {...stylex.props(styles.detail)}>
    <Rows label={label} rows={rows} />
    <Button size="xs" variant="ghost">
      <Icon icon={PlusIcon} />
      {add}
    </Button>
  </div>
);

/** A: one list of facts, each opening in place; the instructions under it. */
const PanelProperties = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const agent = useAgent();
  const lookLabel = useLookName(agent);
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head agent={agent} onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "look",
              icon: CircleIcon,
              label: t`Look`,
              value: <Look agent={agent} label={lookLabel} />,
            },
            {
              id: "model",
              icon: SparklesIcon,
              label: t`Model`,
              value: <ModelValue agent={agent} />,
              detail: (
                <Button
                  onClick={() => {
                    agent.setModelOpen(true);
                  }}
                  size="xs"
                  variant="outline"
                >
                  {t`Change model`}
                </Button>
              ),
            },
            {
              id: "thinking",
              icon: BrainIcon,
              label: t`Think first`,
              value: (
                <Switch
                  aria-label={t`Think first`}
                  checked={agent.thinking}
                  onCheckedChange={(next) => {
                    agent.setThinking(next);
                  }}
                />
              ),
            },
            {
              id: "sources",
              icon: FileIcon,
              label: t`Reads`,
              group: "access",
              value: plural(agent.sources.length, {
                one: "# source",
                other: "# sources",
              }),
              detail: (
                <Detail
                  add={t`Add source`}
                  label={t`Sources`}
                  rows={agent.sources}
                />
              ),
            },
            {
              id: "tools",
              icon: WrenchIcon,
              label: t`May use`,
              group: "access",
              value: plural(agent.tools.length, {
                one: "# tool",
                other: "# tools",
              }),
              detail: (
                <Detail add={t`Add tool`} label={t`Tools`} rows={agent.tools} />
              ),
            },
            {
              id: "fields",
              icon: ListIcon,
              label: t`Returns`,
              group: "access",
              value: plural(agent.fields.length, {
                one: "# field",
                other: "# fields",
              }),
              detail: (
                <Detail
                  add={t`Add field`}
                  label={t`Fields`}
                  rows={agent.fields}
                />
              ),
            },
            {
              id: "runs",
              icon: HistoryIcon,
              label: t`Last run`,
              group: "runs",
              value: t`Today, 14:02`,
              detail: <Runs />,
            },
          ]}
          orientation="horizontal"
        />
        <SidePanelSection flat title={t`Instructions`}>
          <Textarea
            aria-label={t`Instructions`}
            autoResize
            onValueChange={(next) => {
              agent.setInstructions(next);
            }}
            rows={6}
            value={agent.instructions}
          />
        </SidePanelSection>
      </SidePanelContent>
      <ModelPicker
        model={agent.model}
        onOpenChange={(next) => {
          agent.setModelOpen(next);
        }}
        onPick={(next, think) => {
          agent.setModel(next);
          agent.setThinking(think);
        }}
        open={agent.modelOpen}
      />
    </SidePanel>
  );
};

/** B: the same head over four views, each holding one or two things. */
const PanelTabs = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const agent = useAgent();
  const lookLabel = useLookName(agent);
  return (
    <SidePanel aria-label={t`Step`} defaultValue="setup" framed>
      <Head
        agent={agent}
        onClose={onClose}
        views={[
          { value: "setup", label: t`Setup`, icon: SparklesIcon },
          { value: "access", label: t`Access`, icon: WrenchIcon },
          { value: "test", label: t`Test`, icon: PlayIcon },
          { value: "runs", label: t`Runs`, icon: HistoryIcon },
        ]}
      />
      <SidePanelContent value="setup">
        <SidePanelSection title={t`Look and model`}>
          <ItemGroup aria-label={t`Look and model`}>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t`Look`}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Look agent={agent} label={lookLabel} />
              </ItemActions>
            </Item>
            <Item
              onClick={() => {
                agent.setModelOpen(true);
              }}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>
                  <ModelValue agent={agent} />
                </ItemTitle>
                <ItemDescription>{agent.current?.hint}</ItemDescription>
              </ItemContent>
            </Item>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t`Think first`}</ItemTitle>
                <ItemDescription>{t`Slower, better on hard cases`}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t`Think first`}
                  checked={agent.thinking}
                  onCheckedChange={(next) => {
                    agent.setThinking(next);
                  }}
                />
              </ItemActions>
            </Item>
          </ItemGroup>
        </SidePanelSection>
        <SidePanelSection card={false} title={t`Instructions`}>
          <Textarea
            aria-label={t`Instructions`}
            autoResize
            onValueChange={(next) => {
              agent.setInstructions(next);
            }}
            rows={6}
            value={agent.instructions}
          />
        </SidePanelSection>
      </SidePanelContent>
      <SidePanelContent value="access">
        <SidePanelSection title={t`Reads`}>
          <Rows label={t`Sources`} rows={agent.sources} />
          <SidePanelSectionAdd>{t`Add source`}</SidePanelSectionAdd>
        </SidePanelSection>
        <SidePanelSection title={t`May use`}>
          <Rows label={t`Tools`} rows={agent.tools} />
          <SidePanelSectionAdd>{t`Add tool`}</SidePanelSectionAdd>
        </SidePanelSection>
        <SidePanelSection title={t`Returns`}>
          <Rows label={t`Fields`} rows={agent.fields} />
          <SidePanelSectionAdd>{t`Add field`}</SidePanelSectionAdd>
        </SidePanelSection>
      </SidePanelContent>
      <SidePanelContent value="test">
        <SidePanelSection title={t`Examples`}>
          <ItemGroup aria-label={t`Examples`}>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{t`9 of 10 examples right`}</ItemTitle>
                <ItemDescription>{t`Last test, yesterday`}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button size="xs" variant="outline">
                  {t`Test again`}
                </Button>
              </ItemActions>
            </Item>
          </ItemGroup>
        </SidePanelSection>
      </SidePanelContent>
      <SidePanelContent value="runs">
        <SidePanelSection title={t`Last runs`}>
          <Runs />
        </SidePanelSection>
      </SidePanelContent>
      <ModelPicker
        model={agent.model}
        onOpenChange={(next) => {
          agent.setModelOpen(next);
        }}
        onPick={(next, think) => {
          agent.setModel(next);
          agent.setThinking(think);
        }}
        open={agent.modelOpen}
      />
    </SidePanel>
  );
};

/** C's chip: a quiet button with its count; its list in a popover. */
const Chip = ({
  icon,
  label,
  title,
  children,
}: {
  icon: IconData;
  label: string;
  title: string;
  children: React.ReactNode;
}) => (
  <Popover>
    <PopoverTrigger asChild>
      <Button size="xs" variant="secondary">
        <Icon icon={icon} />
        {label}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start">
      <PopoverHeader>
        <PopoverTitle>{title}</PopoverTitle>
      </PopoverHeader>
      {children}
    </PopoverContent>
  </Popover>
);

/** C: the instructions are the panel; the rest are chips under them. */
const PanelBrief = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const agent = useAgent();
  const lookLabel = useLookName(agent);
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head agent={agent} onClose={onClose} />
      <SidePanelContent>
        <div {...stylex.props(styles.brief)}>
          <Textarea
            aria-label={t`Instructions`}
            autoResize
            onValueChange={(next) => {
              agent.setInstructions(next);
            }}
            rows={10}
            value={agent.instructions}
          />
          <div {...stylex.props(styles.chips)}>
            <Look agent={agent} label={lookLabel} variant="secondary" />
            <Button
              onClick={() => {
                agent.setModelOpen(true);
              }}
              size="xs"
              variant="secondary"
            >
              <ModelValue agent={agent} />
            </Button>
            <Button
              aria-pressed={agent.thinking}
              onClick={() => {
                agent.setThinking(!agent.thinking);
              }}
              size="xs"
              variant={agent.thinking ? "outline" : "secondary"}
            >
              <Icon icon={BrainIcon} />
              {agent.thinking ? t`Thinks first` : t`Answers at once`}
            </Button>
            <Chip
              icon={FileIcon}
              label={plural(agent.sources.length, {
                one: "# source",
                other: "# sources",
              })}
              title={t`What it reads`}
            >
              <Rows label={t`Sources`} rows={agent.sources} />
            </Chip>
            <Chip
              icon={WrenchIcon}
              label={plural(agent.tools.length, {
                one: "# tool",
                other: "# tools",
              })}
              title={t`What it may use`}
            >
              <Rows label={t`Tools`} rows={agent.tools} />
            </Chip>
            <Chip
              icon={ListIcon}
              label={plural(agent.fields.length, {
                one: "# field",
                other: "# fields",
              })}
              title={t`What it returns`}
            >
              <Rows label={t`Fields`} rows={agent.fields} />
            </Chip>
          </div>
          <Text color="muted" size="sm">
            {t`Last run today at 14:02, done in 1,2 s.`}
          </Text>
        </div>
      </SidePanelContent>
      <ModelPicker
        model={agent.model}
        onOpenChange={(next) => {
          agent.setModelOpen(next);
        }}
        onPick={(next, think) => {
          agent.setModel(next);
          agent.setThinking(think);
        }}
        open={agent.modelOpen}
      />
    </SidePanel>
  );
};

/** D's numbers for the last day: each with how it moved since yesterday. */
const useHealth = () => {
  const { t } = useLingui();
  return {
    stats: [
      {
        label: t`Invoices read`,
        value: "137",
        change: "+51",
        variant: "success" as const,
      },
      {
        label: t`Takes`,
        value: "2,4 s",
        change: "+1,6 s",
        variant: "warning" as const,
      },
      {
        label: t`Fields left empty`,
        value: "4%",
        change: t`+3 pt`,
        variant: "warning" as const,
      },
      {
        label: t`Asked first`,
        value: "3",
        change: t`Same`,
        variant: "default" as const,
      },
    ],
    // Seconds per run over the last day, an hour a point; slower since 09:40.
    takes: [
      0.8, 0.7, 0.8, 0.9, 0.8, 0.7, 0.8, 0.9, 0.8, 2.1, 2.6, 2.4, 2.5, 2.3, 2.4,
    ],
    // The last run, each step and how long it took, in the run's order.
    timeline: [
      {
        step: t`Invoice comes in`,
        app: { name: "Gmail", logo: GmailLogo },
        ms: 170,
      },
      { step: t`Find the supplier`, app: { name: "Exact" }, ms: 280 },
      {
        step: t`Read the invoice`,
        app: { name: "Mistral", logo: MistralLogo },
        ms: 1180,
      },
      {
        step: t`Choose a way`,
        app: { name: "Grasp", logo: GraspLogo },
        ms: 30,
      },
      { step: t`Book the invoice in Exact`, app: { name: "Exact" }, ms: 250 },
    ],
  };
};

/** D: a one-line head with its state, over how it is doing, its setup, its runs and its settings. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const agent = useAgent();
  const health = useHealth();
  const model = agent.current?.name;
  const slowest = Math.max(...health.timeline.map((step) => step.ms));
  // Each step's start in the run, so its span sits where it ran.
  const spans = health.timeline.map((step, index) => ({
    ...step,
    start: health.timeline
      .slice(0, index)
      .reduce((sum, before) => sum + before.ms, 0),
  }));
  const whole = health.timeline.reduce((sum, step) => sum + step.ms, 0);
  const [limit, setLimit] = useState<string[]>(["30"]);
  const output = `{
  "supplier": "Drukkerij Delta",
  "total": 1240.00,
  "vat": 215.21,
  "date": "2026-11-28"
}`;
  const input = `{
  "file": "factuur-0412.pdf",
  "from": "facturen@drukkerijdelta.nl"
}`;
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Tabs defaultValue="overview">
        <SidePanelContent>
          <StepHead
            line={model === undefined ? t`Agent` : t`Agent · ${model}`}
            mark={
              agent.current === undefined ? null : (
                <BrandIcon
                  decorative
                  logo={providerLogo[agent.current.provider].logo}
                  name={providerLogo[agent.current.provider].name}
                  size="sm"
                />
              )
            }
            name={agent.name}
            onClose={onClose}
            state={<Badge size="sm" variant="warning">{t`Slow`}</Badge>}
          />
          <TabsList aria-label={t`Step`} fullWidth>
            <TabsTrigger value="overview">{t`Overview`}</TabsTrigger>
            <TabsTrigger value="setup">{t`Setup`}</TabsTrigger>
            <TabsTrigger value="runs">{t`Runs`}</TabsTrigger>
            <TabsTrigger value="settings">{t`Settings`}</TabsTrigger>
          </TabsList>
          <TabsContent style={styles.view} value="overview">
            <Alert variant="warning">
              <AlertTitle>{t`Slower than usual since 09:40`}</AlertTitle>
              <AlertDescription>
                {t`Reading an invoice takes three times as long as yesterday, and 4% of invoices came back with a field left empty.`}
              </AlertDescription>
              <AlertAction>
                <Button
                  onClick={() => {
                    agent.setModelOpen(true);
                  }}
                  size="xs"
                >
                  {t`Choose another model`}
                </Button>
                <Button size="xs" variant="outline">
                  {t`Mute for a day`}
                </Button>
              </AlertAction>
            </Alert>
            <SidePanelSection
              card={false}
              title={t`Last 24 hours, against yesterday`}
            >
              <StatGroup aria-label={t`Last 24 hours`} columns={2}>
                {health.stats.map((stat) => (
                  <Stat key={stat.label} {...stat} />
                ))}
              </StatGroup>
              <ChartSparkline
                aria-label={t`Seconds per invoice, last 24 hours`}
                area
                size="lg"
                summary={t`Up from 0,8 to 2,4 seconds since 09:40`}
                values={health.takes}
              />
            </SidePanelSection>
            <SidePanelSection title={t`Quick actions`}>
              <ItemGroup aria-label={t`Quick actions`}>
                <ActionRow
                  icon={PlayIcon}
                  title={t`Test with the last invoice`}
                />
                <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
                <ActionRow icon={BellIcon} title={t`Tell me when it fails`} />
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection title={t`Details`}>
              <ItemGroup aria-label={t`Details`}>
                <Fact label={t`Step ID`} value="read_invoice" />
                <Fact label={t`When it fails`} value={t`Tries 3 times`} />
                <Fact label={t`Changed`} value={t`Yesterday, by Sanne`} />
              </ItemGroup>
            </SidePanelSection>
          </TabsContent>
          <TabsContent style={styles.view} value="setup">
            <SidePanelSection title={t`Model`}>
              <ItemGroup aria-label={t`Model`}>
                <Item
                  onClick={() => {
                    agent.setModelOpen(true);
                  }}
                  size="sm"
                >
                  {agent.current === undefined ? null : (
                    <ItemMedia>
                      <BrandIcon
                        decorative
                        logo={providerLogo[agent.current.provider].logo}
                        name={providerLogo[agent.current.provider].name}
                        size="sm"
                      />
                    </ItemMedia>
                  )}
                  <ItemContent>
                    <ItemTitle>{agent.current?.name}</ItemTitle>
                    <ItemDescription>{agent.current?.hint}</ItemDescription>
                  </ItemContent>
                </Item>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t`Think first`}</ItemTitle>
                    <ItemDescription>{t`Slower, better on hard cases`}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-label={t`Think first`}
                      checked={agent.thinking}
                      onCheckedChange={(next) => {
                        agent.setThinking(next);
                      }}
                    />
                  </ItemActions>
                </Item>
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`Instructions`}>
              <Textarea
                aria-label={t`Instructions`}
                autoResize
                onValueChange={(next) => {
                  agent.setInstructions(next);
                }}
                rows={5}
                value={agent.instructions}
              />
            </SidePanelSection>
            <SidePanelSection title={t`Reads`}>
              <Rows label={t`Sources`} rows={agent.sources} />
              <SidePanelSectionAdd>{t`Add source`}</SidePanelSectionAdd>
            </SidePanelSection>
            <SidePanelSection title={t`May use`}>
              <Rows label={t`Tools`} rows={agent.tools} />
              <SidePanelSectionAdd>{t`Add tool`}</SidePanelSectionAdd>
            </SidePanelSection>
            <SidePanelSection title={t`Returns`}>
              <Rows label={t`Fields`} rows={agent.fields} />
              <SidePanelSectionAdd>{t`Add field`}</SidePanelSectionAdd>
            </SidePanelSection>
          </TabsContent>
          <TabsContent style={styles.view} value="runs">
            <SidePanelSection
              action={<Badge size="sm" variant="success">{t`Done`}</Badge>}
              card={false}
              title={t`Run 319, just now`}
            >
              <StatGroup aria-label={t`Run 319, just now`} columns={3}>
                <Stat label={t`Took`} value="1,9 s" />
                <Stat label={t`Tokens`} value="5,1k" />
                <Stat label={t`This step`} value={t`${slowest} ms`} />
              </StatGroup>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`Each step`}>
              <Table density="compact">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t`Step`}</TableHead>
                    <TableHead>{t`When`}</TableHead>
                    <TableHead align="end">{t`Took`}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {spans.map(({ step: name, app, ms, start }) => (
                    <TableRow key={name}>
                      <TableCell rowHeader>
                        <span {...stylex.props(styles.stepName)}>
                          <BrandIcon
                            decorative
                            logo={app.logo}
                            name={app.name}
                            size="xs"
                            tile
                          />
                          <Text as="span" size="sm" truncate>
                            {name}
                          </Text>
                        </span>
                      </TableCell>
                      <TableCell>
                        <span {...stylex.props(styles.track)}>
                          <span
                            {...stylex.props(
                              styles.span(
                                `${(start / whole) * 100}%`,
                                `${Math.max((ms / whole) * 100, 2)}%`
                              ),
                              ms === slowest && styles.spanSlow
                            )}
                          />
                        </span>
                      </TableCell>
                      <TableCell align="end">
                        <Text
                          as="span"
                          color={ms === slowest ? "default" : "muted"}
                          size="sm"
                        >
                          {t`${ms} ms`}
                        </Text>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`What went in`}>
              <CodeBlock language="json" size="sm">
                <CodeBlockContent>{input}</CodeBlockContent>
              </CodeBlock>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`What came out`}>
              <CodeBlock language="json" size="sm">
                <CodeBlockContent>{output}</CodeBlockContent>
              </CodeBlock>
            </SidePanelSection>
          </TabsContent>
          <TabsContent style={styles.view} value="settings">
            <SidePanelSection title={t`When it fails`}>
              <ItemGroup aria-label={t`When it fails`}>
                <SwitchRow
                  line={t`Up to 3 times, the wait doubling each time`}
                  start
                  title={t`Try again`}
                />
                <SwitchRow
                  line={t`Skip this step instead of stopping the run`}
                  start={false}
                  title={t`Carry on`}
                />
                <SwitchRow
                  line={t`Finance gets a note in their Inbox`}
                  start
                  title={t`Tell someone`}
                />
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection title={t`Time`}>
              <ItemGroup aria-label={t`Time`}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t`Gives up after`}</ItemTitle>
                    <ItemDescription>{t`Counts toward the run's limit`}</ItemDescription>
                  </ItemContent>
                  <ItemFooter>
                    <ToggleGroup
                      fullWidth
                      aria-label={t`Gives up after`}
                      onValueChange={(next) => {
                        if (next.length > 0) {
                          setLimit(next);
                        }
                      }}
                      size="sm"
                      value={limit}
                    >
                      <ToggleGroupItem value="10">{t`10 s`}</ToggleGroupItem>
                      <ToggleGroupItem value="30">{t`30 s`}</ToggleGroupItem>
                      <ToggleGroupItem value="60">{t`60 s`}</ToggleGroupItem>
                    </ToggleGroup>
                  </ItemFooter>
                </Item>
                <SwitchRow
                  line={t`Runs pass this step without doing it`}
                  start={false}
                  title={t`Paused`}
                />
              </ItemGroup>
            </SidePanelSection>
          </TabsContent>
        </SidePanelContent>
      </Tabs>
      <ModelPicker
        model={agent.model}
        onOpenChange={(next) => {
          agent.setModelOpen(next);
        }}
        onPick={(next, think) => {
          agent.setModel(next);
          agent.setThinking(think);
        }}
        open={agent.modelOpen}
      />
    </SidePanel>
  );
};

/** The card on the canvas: the agent card as it is chosen. */
const Card = () => {
  const spec = useInvoiceReader();
  // The same counts as its panel: two sources, four fields.
  return <AgentCard spec={{ ...spec, sources: 2, outputs: 4 }} />;
};

export const agentNode: NodeEntry = {
  id: "agent",
  icon: SparklesIcon,
  name: msg({ message: "Agent", context: "a workflow step an agent does" }),
  sdk: "today",
  directions: [
    {
      id: "d",
      name: msg`Health`,
      idea: msg`A one-line head with its state, then how it is doing, its setup, its runs and its settings, as in the reference video.`,
      card: () => <Card />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Properties`,
      idea: msg`One list of facts that open in place, the instructions under it.`,
      card: () => <Card />,
      panel: ({ onClose }) => <PanelProperties onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Tabs`,
      idea: msg`The same head over four views: setup, access, test and runs.`,
      card: () => <Card />,
      panel: ({ onClose }) => <PanelTabs onClose={onClose} />,
    },
    {
      id: "c",
      name: msg`Brief`,
      idea: msg`The instructions are the panel; everything else is a chip under them.`,
      card: () => <Card />,
      panel: ({ onClose }) => <PanelBrief onClose={onClose} />,
    },
  ],
};
