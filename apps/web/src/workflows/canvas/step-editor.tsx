import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CalendarIcon,
  FileIcon,
  FlaskConicalIcon,
  FolderIcon,
  GlobeIcon,
  HashIcon,
  Icon,
  PlayIcon,
  TypeIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import {
  ClaudeLogo,
  GmailLogo,
  HubSpotLogo,
  MistralLogo,
  OpenAILogo,
} from "../../connections/brand-logos.ts";
import type { AgentSpec } from "./agent-card.tsx";
import { AppMark, apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import { Orb, orbHues, orbs } from "./orbs.tsx";
import type { OrbHue, OrbId } from "./orbs.tsx";

// The step editor, simulated (concept/workflow-canvas only): what a press on
// an AI step or an agent opens, in Damsko's side panel, one column of flat
// sections as an agent builder needs them: who it is (name, orb, purpose),
// the model, its instructions, its sources, its tools, the fields it must
// return, a test, and its last runs. Every add and change opens its picker
// with sample content; nothing reaches core.

const styles = stylex.create({
  // The panel stands over the board's right edge, the window's height.
  seat: {
    position: "fixed",
    insetBlock: space["4"],
    insetInlineEnd: space["4"],
    zIndex: 30,
    width: `min(${size.sidePanelWidth}, calc(100vw - ${space["8"]}))`,
  },
  models: { display: "flex", flexDirection: "column", gap: space["3"] },
});

/** A model a step can run on, with what it is good at. */
interface Model {
  id: string;
  provider: "mistral" | "anthropic" | "openai";
  name: string;
  hint: string;
}

/** The providers' marks. */
export const providerLogo = {
  mistral: { logo: MistralLogo, name: "Mistral" },
  anthropic: { logo: ClaudeLogo, name: "Anthropic" },
  openai: { logo: OpenAILogo, name: "OpenAI" },
} as const;

/** The models, with plain hints of speed, cost and quality. */
export const useModels = (): Model[] => {
  const { t } = useLingui();
  return [
    {
      id: "mistral-small",
      provider: "mistral",
      name: "Mistral Small",
      hint: t`Fast · Cheap · Good for fixed fields`,
    },
    {
      id: "mistral-medium",
      provider: "mistral",
      name: "Mistral Medium",
      hint: t`Fast · Mid-priced · Good all round`,
    },
    {
      id: "mistral-large",
      provider: "mistral",
      name: "Mistral Large",
      hint: t`Steady · Dearer · For harder judgement`,
    },
    {
      id: "claude-haiku",
      provider: "anthropic",
      name: "Claude Haiku 5.5",
      hint: t`Fastest · Cheap · Short answers`,
    },
    {
      id: "claude-sonnet",
      provider: "anthropic",
      name: "Claude Sonnet 5.5",
      hint: t`Fast · Mid-priced · Strong at reading and tools`,
    },
    {
      id: "claude-opus",
      provider: "anthropic",
      name: "Claude Opus 5.5",
      hint: t`Slower · Dearest · The deepest work`,
    },
    {
      id: "gpt-mini",
      provider: "openai",
      name: "GPT-5 mini",
      hint: t`Fast · Cheap · Good all round`,
    },
  ];
};

/** A row of a list: its mark, its name, a line, and a detail at its end. */
interface Row {
  id: string;
  icon?: IconData;
  logo?: App;
  name: string;
  line?: string;
  detail?: string;
}

/** A list of rows, in a flat section, with its one action. */
const Rows = ({ rows, label }: { rows: Row[]; label: string }) => (
  <ItemGroup aria-label={label}>
    {rows.map((row) => (
      <Item key={row.id} size="xs">
        <ItemMedia>
          {row.logo === undefined ? (
            <Icon icon={row.icon ?? FileIcon} />
          ) : (
            <AppMark app={row.logo} size="xs" />
          )}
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

/** A picker: a dialog of choices, each a row; a press picks it and closes. */
const Picker = ({
  open,
  onOpenChange,
  title,
  description,
  choices,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  choices: Row[];
  onPick: (row: Row) => void;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <ItemGroup aria-label={title}>
          {choices.map((row) => (
            <Item
              key={row.id}
              onClick={() => {
                onPick(row);
                onOpenChange(false);
              }}
              size="sm"
              variant="outline"
            >
              <ItemMedia>
                {row.logo === undefined ? (
                  <Icon icon={row.icon ?? FileIcon} />
                ) : (
                  <AppMark app={row.logo} size="sm" />
                )}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{row.name}</ItemTitle>
                {row.line === undefined ? null : (
                  <ItemDescription>{row.line}</ItemDescription>
                )}
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </DialogBody>
    </DialogContent>
  </Dialog>
);

/** The model picker: providers, their models with hints, and thinking first. */
export const ModelPicker = ({
  open,
  onOpenChange,
  model,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model: string;
  onPick: (model: string, thinking: boolean) => void;
}) => {
  const { t } = useLingui();
  const models = useModels();
  const [provider, setProvider] = useState<string>(
    models.find((each) => each.id === model)?.provider ?? "mistral"
  );
  const [chosen, setChosen] = useState(model);
  const [thinking, setThinking] = useState(false);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Change the model`}</DialogTitle>
          <DialogDescription>
            {t`Every model runs through your own provider. A faster one costs less; a stronger one judges better.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.models)}>
            <ToggleGroup
              fullWidth
              aria-label={t`Provider`}
              onValueChange={(next) => {
                const [value] = next;
                if (value !== undefined) {
                  setProvider(value);
                }
              }}
              size="sm"
              value={[provider]}
            >
              {(["mistral", "anthropic", "openai"] as const).map((each) => (
                <ToggleGroupItem key={each} value={each}>
                  <BrandIcon
                    decorative
                    logo={providerLogo[each].logo}
                    name={providerLogo[each].name}
                    size="xs"
                    tile={false}
                  />
                  {providerLogo[each].name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <ItemGroup aria-label={t`Models`}>
              {models
                .filter((each) => each.provider === provider)
                .map((each) => (
                  <Item
                    active={each.id === chosen}
                    key={each.id}
                    onClick={() => {
                      setChosen(each.id);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    <ItemMedia>
                      <BrandIcon
                        decorative
                        logo={providerLogo[each.provider].logo}
                        name={providerLogo[each.provider].name}
                        size="sm"
                        tile={false}
                      />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{each.name}</ItemTitle>
                      <ItemDescription>{each.hint}</ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
            </ItemGroup>
            <Item size="sm" variant="muted">
              <ItemContent>
                <ItemTitle>{t`Think first`}</ItemTitle>
                <ItemDescription>
                  {t`It reasons before it answers: better on hard cases, slower and dearer.`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t`Think first`}
                  checked={thinking}
                  onCheckedChange={setThinking}
                />
              </ItemActions>
            </Item>
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            onClick={() => {
              onPick(chosen, thinking);
              onOpenChange(false);
            }}
          >
            {t`Use this model`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** A new field: its name and its kind. */
const FieldPicker = ({
  open,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (name: string, kind: string) => void;
}) => {
  const { t } = useLingui();
  const [name, setName] = useState("");
  const [kind, setKind] = useState("text");
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Add a field`}</DialogTitle>
          <DialogDescription>
            {t`What it must return each time, by name, so the next step can use it.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <FieldGroup>
            <Field name="name">
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input
                onValueChange={setName}
                placeholder={t`Invoice date`}
                value={name}
              />
            </Field>
            <Field name="kind">
              <FieldLabel>{t`Kind`}</FieldLabel>
              <ToggleGroup
                fullWidth
                aria-label={t`Kind`}
                onValueChange={(next) => {
                  const [value] = next;
                  if (value !== undefined) {
                    setKind(value);
                  }
                }}
                size="sm"
                value={[kind]}
              >
                <ToggleGroupItem value="text">{t`Text`}</ToggleGroupItem>
                <ToggleGroupItem value="amount">{t`Amount`}</ToggleGroupItem>
                <ToggleGroupItem value="date">{t`Date`}</ToggleGroupItem>
                <ToggleGroupItem value="number">{t`Number`}</ToggleGroupItem>
              </ToggleGroup>
            </Field>
          </FieldGroup>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            onClick={() => {
              onAdd(name === "" ? t`Invoice date` : name, kind);
              setName("");
              onOpenChange(false);
            }}
          >
            {t`Add field`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Which picker stands open. */
type Open = "model" | "source" | "tool" | "field" | null;

/** The editor's sample lists, in the page's language. */
const useSamples = () => {
  const { t } = useLingui();
  const kinds: Record<string, { icon: IconData; name: string }> = {
    text: { icon: TypeIcon, name: t`Text` },
    amount: { icon: HashIcon, name: t`Amount` },
    date: { icon: CalendarIcon, name: t`Date` },
    number: { icon: HashIcon, name: t`Number` },
  };
  return {
    kinds,
    sources: [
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
        line: t`Folder in SharePoint · 412 files`,
      },
    ] satisfies Row[],
    sourceChoices: [
      {
        id: "file",
        icon: FileIcon,
        name: t`File`,
        line: t`A PDF, a sheet or a document`,
      },
      {
        id: "folder",
        icon: FolderIcon,
        name: t`Folder`,
        line: t`Everything in a folder, kept up to date`,
      },
      {
        id: "connector",
        logo: { logo: HubSpotLogo, name: "HubSpot" },
        name: t`Connector`,
        line: t`Records from a connected app`,
      },
      {
        id: "website",
        icon: GlobeIcon,
        name: t`Website`,
        line: t`Pages from a site, read again each week`,
      },
    ] satisfies Row[],
    tools: [
      {
        id: "exact",
        logo: apps.exact,
        name: t`Look up a supplier`,
        line: "Exact",
      },
      {
        id: "outlook",
        logo: apps.outlook,
        name: t`Reply to an email`,
        line: "Outlook",
        detail: t`Asks first`,
      },
    ] satisfies Row[],
    toolChoices: [
      {
        id: "hubspot",
        logo: { logo: HubSpotLogo, name: "HubSpot" },
        name: t`Find a contact`,
        line: "HubSpot",
      },
      {
        id: "gmail",
        logo: { logo: GmailLogo, name: "Gmail" },
        name: t`Search emails`,
        line: "Gmail",
      },
      {
        id: "exact-book",
        logo: apps.exact,
        name: t`Book a purchase invoice`,
        line: "Exact",
      },
    ] satisfies Row[],
    fields: [
      { id: "supplier", name: t`Supplier`, kind: "text" },
      { id: "total", name: t`Total`, kind: "amount" },
      { id: "vat", name: t`VAT`, kind: "amount" },
    ],
  };
};

/** The last runs: each with how it went, how long and what it cost. */
const Runs = () => {
  const { t } = useLingui();
  const runs = [
    { id: "r1", when: t`Today, 14:02`, ok: true, detail: "1,2 s · € 0,002" },
    { id: "r2", when: t`Today, 11:47`, ok: true, detail: "1,4 s · € 0,002" },
    {
      id: "r3",
      when: t`Yesterday, 16:30`,
      ok: false,
      detail: "0,6 s · € 0,001",
    },
  ];
  return (
    <ItemGroup aria-label={t`Last runs`}>
      {runs.map((run) => (
        <Item key={run.id} size="xs">
          <ItemContent>
            <ItemTitle>{run.when}</ItemTitle>
          </ItemContent>
          <ItemDetail>{run.detail}</ItemDetail>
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

/** The editor of an AI step or an agent. */
export const StepEditor = ({
  spec,
  onClose,
}: {
  spec: AgentSpec;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const samples = useSamples();
  const models = useModels();
  const [name, setName] = useState(spec.name);
  const [orb, setOrb] = useState<OrbId>(spec.orb);
  const [hue, setHue] = useState<OrbHue>(spec.hue);
  const [purpose, setPurpose] = useState(spec.purpose);
  const [model, setModel] = useState(
    models.find((each) => each.name.endsWith(spec.model.name))?.id ??
      "mistral-small"
  );
  const [thinking, setThinking] = useState(false);
  const [sources, setSources] = useState<Row[]>(samples.sources);
  const [tools, setTools] = useState<Row[]>(
    spec.kind === "agent" ? samples.tools : []
  );
  const [fields, setFields] = useState(samples.fields);
  const [open, setOpen] = useState<Open>(null);
  const [instructions, setInstructions] = useState(
    t`Read the invoice that came in. Take the supplier as it is written on the invoice, the total including VAT and the VAT itself. If a number is unclear, leave the field empty and say why.`
  );
  const current = models.find((each) => each.id === model) ?? models[0];
  const close = (next: boolean) => {
    if (!next) {
      setOpen(null);
    }
  };
  return (
    <div data-editor="" {...stylex.props(styles.seat)}>
      <SidePanel aria-label={t`Step`} framed>
        <SidePanelHeader
          actions={
            <Button size="sm" variant="outline">
              <Icon icon={PlayIcon} />
              {t({ message: "Test", context: "run a workflow step once" })}
            </Button>
          }
          description={purpose}
          icon={<Orb hue={hue} orb={orb} size="lg" />}
          onClose={onClose}
          rename={{ label: t`Step name`, onSubmit: setName }}
          title={name}
        />
        <SidePanelContent>
          <SidePanelSection flat title={t`Identity`}>
            <FieldGroup>
              <Field name="orb">
                <FieldLabel>{t`Orb`}</FieldLabel>
                <ToggleGroup
                  fullWidth
                  aria-label={t`Orb`}
                  onValueChange={(next) => {
                    const [value] = next;
                    const found = orbs.find((each) => each.id === value);
                    if (found !== undefined) {
                      setOrb(found.id);
                    }
                  }}
                  size="sm"
                  value={[orb]}
                >
                  {orbs.map((each) => (
                    <ToggleGroupItem
                      aria-label={i18n._(each.name)}
                      key={each.id}
                      value={each.id}
                    >
                      <Orb hue={hue} orb={each.id} size="sm" />
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
              <Field name="hue">
                <FieldLabel>{t`Colour`}</FieldLabel>
                <ToggleGroup
                  fullWidth
                  aria-label={t`Colour`}
                  onValueChange={(next) => {
                    const found = orbHues.find((each) => each.id === next[0]);
                    if (found !== undefined) {
                      setHue(found.id);
                    }
                  }}
                  size="sm"
                  value={[hue]}
                >
                  {orbHues.map((each) => (
                    <ToggleGroupItem
                      aria-label={i18n._(each.name)}
                      key={each.id}
                      value={each.id}
                    >
                      <Orb hue={each.id} orb={orb} size="sm" />
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
              <Field name="purpose">
                <FieldLabel>{t`What it does`}</FieldLabel>
                <Textarea
                  autoResize
                  onValueChange={setPurpose}
                  rows={2}
                  value={purpose}
                />
              </Field>
            </FieldGroup>
          </SidePanelSection>
          <SidePanelSection
            action={
              <Button
                onClick={() => {
                  setOpen("model");
                }}
                size="xs"
                variant="ghost"
              >
                {t`Change model`}
              </Button>
            }
            flat
            title={t`Model`}
          >
            {current === undefined ? null : (
              <Rows
                label={t`Model`}
                rows={[
                  {
                    id: current.id,
                    logo: providerLogo[current.provider],
                    name: current.name,
                    line: thinking
                      ? `${current.hint} · ${t`Thinks first`}`
                      : current.hint,
                  },
                ]}
              />
            )}
          </SidePanelSection>
          <SidePanelSection flat title={t`Instructions`}>
            <Field name="instructions">
              <Textarea
                aria-label={t`Instructions`}
                autoResize
                onValueChange={setInstructions}
                rows={4}
                value={instructions}
              />
            </Field>
          </SidePanelSection>
          <SidePanelSection
            action={
              <Button
                onClick={() => {
                  setOpen("source");
                }}
                size="xs"
                variant="ghost"
              >
                {t`Add source`}
              </Button>
            }
            flat
            title={t`Sources`}
          >
            <Rows label={t`Sources`} rows={sources} />
          </SidePanelSection>
          <SidePanelSection
            action={
              <Button
                onClick={() => {
                  setOpen("tool");
                }}
                size="xs"
                variant="ghost"
              >
                {t`Add tool`}
              </Button>
            }
            flat
            title={t`Tools`}
          >
            {tools.length === 0 ? (
              <Text color="muted" size="sm">
                {t`No tools: it only reads and answers.`}
              </Text>
            ) : (
              <Rows label={t`Tools`} rows={tools} />
            )}
          </SidePanelSection>
          <SidePanelSection
            action={
              <Button
                onClick={() => {
                  setOpen("field");
                }}
                size="xs"
                variant="ghost"
              >
                {t`Add field`}
              </Button>
            }
            flat
            title={t`Fields it returns`}
          >
            <Rows
              label={t`Fields it returns`}
              rows={fields.map((field) => ({
                id: field.id,
                icon: samples.kinds[field.kind]?.icon ?? TypeIcon,
                name: field.name,
                detail: samples.kinds[field.kind]?.name,
              }))}
            />
          </SidePanelSection>
          <SidePanelSection flat title={t`Test`}>
            <Item size="xs">
              <ItemMedia>
                <Icon icon={FlaskConicalIcon} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t`9 of 10 examples right`}</ItemTitle>
                <ItemDescription>{t`Last test, yesterday`}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button size="xs" variant="outline">
                  {t`Test with an example`}
                </Button>
              </ItemActions>
            </Item>
          </SidePanelSection>
          <SidePanelSection flat title={t`Last runs`}>
            <Runs />
          </SidePanelSection>
        </SidePanelContent>
      </SidePanel>
      <ModelPicker
        model={model}
        onOpenChange={close}
        onPick={(next, think) => {
          setModel(next);
          setThinking(think);
        }}
        open={open === "model"}
      />
      <Picker
        choices={samples.sourceChoices}
        description={t`What it may read for this step. It reads nothing else.`}
        onOpenChange={close}
        onPick={(row) => {
          setSources((now) => [
            ...now,
            { ...row, id: `${row.id}-${String(now.length)}` },
          ]);
        }}
        open={open === "source"}
        title={t`Add a source`}
      />
      <Picker
        choices={samples.toolChoices}
        description={t`What it may do in your connected apps. Anything that changes something asks first.`}
        onOpenChange={close}
        onPick={(row) => {
          setTools((now) => [...now, row]);
        }}
        open={open === "tool"}
        title={t`Add a tool`}
      />
      <FieldPicker
        onAdd={(field, kind) => {
          setFields((now) => [
            ...now,
            { id: `field-${String(now.length)}`, name: field, kind },
          ]);
        }}
        onOpenChange={close}
        open={open === "field"}
      />
    </div>
  );
};
