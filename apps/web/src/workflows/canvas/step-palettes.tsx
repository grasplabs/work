import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import {
  AppWindowIcon,
  CalendarIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  ClockIcon,
  FileIcon,
  GlobeIcon,
  HourglassIcon,
  Icon,
  InboxIcon,
  LinkIcon,
  ListIcon,
  MessageCircleIcon,
  PlayIcon,
  RepeatIcon,
  SearchIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  TriangleAlertIcon,
  UsersIcon,
  WandSparklesIcon,
  WorkflowIcon,
  XIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";

import {
  GmailLogo,
  HubSpotLogo,
  MicrosoftLogo,
} from "../../connections/brand-logos.ts";
import type { PaletteProps, StageStep } from "./canvas-stage.tsx";
import { ExactMark, OutlookMark } from "./concept-marks.ts";
import { Orb } from "./orbs.tsx";
import type { OrbId } from "./orbs.tsx";

// The step palettes (concept/workflow-canvas only, `?pal=` at #palette):
// five ways to offer the steps a workflow can really have, read from the
// workflow format (grasp-workflow/2: call, generate, decide, forEach, wait,
// waitForEvent, if, try, raise), its four start kinds and the connectors'
// tools (.concept-shots/24-palettes/inventory.md). What needs an SDK or
// core change (an agent as a step, a sub-workflow, parallel branches) is
// shown quietly as coming, never as if it works; the never-tools are left
// out. A press adds a step at the end; a drag carries its compact card onto
// a line, which opens for it.
//
//   lijst        groups with their counts, a row each, its line on hover,
//                arrow keys between rows
//   connectoren  the connected apps first, each opening to its starts and
//                actions; one not connected says so, with Connect
//   zoeken       a search over everything, then recent, then what often
//                comes after this step, then the groups
//   agents       the saved AI steps as orb rows; agents as coming
//   rail         a slim rail of the groups, each opening its flyout

/** The five palettes. */
export type PaletteVariant =
  | "lijst"
  | "connectoren"
  | "zoeken"
  | "agents"
  | "rail";

/** Every palette, in the board's order. */
export const paletteVariants: readonly PaletteVariant[] = [
  "lijst",
  "connectoren",
  "zoeken",
  "agents",
  "rail",
];

/** Whether `value` names a palette. */
export const isPaletteVariant = (value: unknown): value is PaletteVariant =>
  paletteVariants.some((each) => each === value);

/** One step to offer: its card, a line on what it does, and whether it works yet. */
interface Offer {
  step: StageStep;
  line: string;
  /** Needs an SDK or core change: shown as coming, never draggable. */
  soon?: boolean;
}

/** A group of offers. */
interface Group {
  id: string;
  name: string;
  icon: IconData;
  offers: Offer[];
}

const styles = stylex.create({
  panel: { width: "19rem", height: "100%" },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingInline: space.sidePanelPadding,
    paddingBlockStart: space["3"],
  },
  barTitle: {
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  search: { paddingInline: space.sidePanelPadding },
  // The rail: a slim bar of the groups, white and raised.
  rail: {
    display: "flex",
    flexDirection: "column",
    alignSelf: "flex-start",
    gap: space["1"],
    padding: space["1"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
  },
  railRoom: { display: "flex", alignItems: "flex-start", gap: space["2"] },
  flyout: { width: "17rem", maxHeight: "100%" },
  count: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  trigger: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  chevron: { display: "inline-flex", color: colors.mutedForeground },
  tile: {
    display: "grid",
    placeItems: "center",
    width: size.iconDefault,
    height: size.iconDefault,
  },
});

/** A step's card. */
const cardOf = (
  id: string,
  title: string,
  subtitle: string,
  mark: { icon?: IconData; logo?: StageStep["logo"]; orb?: OrbId }
): StageStep => ({ id, title, subtitle, ...mark });

/** The steps the platform has, in the groups a person thinks in. */
const useGroups = (): Group[] => {
  const { t } = useLingui();

  return [
    {
      id: "start",
      name: t({ message: "Start", context: "a group of workflow starts" }),
      icon: ZapIcon,
      offers: [
        {
          step: cardOf("schedule", t`On a schedule`, t`Start · Schedule`, {
            icon: CalendarIcon,
          }),
          line: t`At set times, in your time zone.`,
        },
        {
          step: cardOf(
            "mail-in",
            t`When an email arrives`,
            t`Start · Its own address`,
            { icon: InboxIcon }
          ),
          line: t`Mail sent to the workflow's own address starts it.`,
        },
        {
          step: cardOf(
            "connection",
            t`New mail or a new file`,
            t`Start · Google or Microsoft 365`,
            { logo: { logo: MicrosoftLogo, name: "Microsoft 365" } }
          ),
          line: t`A new message or file in a connected account.`,
        },
        {
          step: cardOf(
            "webhook",
            t`When a webhook is called`,
            t`Start · Webhook`,
            { icon: LinkIcon }
          ),
          line: t`Another system calls an address an admin made.`,
        },
        {
          step: cardOf("hand", t`By hand or from a chat`, t`Start · By hand`, {
            icon: PlayIcon,
          }),
          line: t`Someone starts it, here or by asking Grasp.`,
        },
        {
          step: cardOf(
            "app-event",
            t`Something happens in another app`,
            t`Start · Connector event`,
            { icon: AppWindowIcon }
          ),
          line: t`Linear, Notion and other connectors' own events.`,
          soon: true,
        },
      ],
    },
    {
      id: "think",
      name: t({ message: "Think", context: "a group of AI workflow steps" }),
      icon: SparklesIcon,
      offers: [
        {
          step: cardOf("ai", t`AI step`, t`AI · One answer, in fields`, {
            orb: "door",
          }),
          line: t`Reads what came in and answers in the fields you name.`,
        },
        {
          step: cardOf("sort", t`Sort into kinds`, t`AI · Sort`, {
            orb: "glass",
          }),
          line: t`Puts each item in one of the kinds you give.`,
        },
        {
          step: cardOf("extract", t`Pull out data`, t`AI · Pull out`, {
            orb: "approve",
          }),
          line: t`Takes names, amounts and dates out of a text or file.`,
        },
        {
          step: cardOf("summary", t`Summarise`, t`AI · Summarise`, {
            orb: "silk",
          }),
          line: t`A short version of a long text.`,
        },
        {
          step: cardOf("agent", t`Let an agent do it`, t`Agent`, {
            orb: "bloom",
          }),
          line: t`An agent with its own tools takes over a task.`,
          soon: true,
        },
      ],
    },
    {
      id: "logic",
      name: t({ message: "Logic", context: "a group of workflow steps" }),
      icon: SplitIcon,
      offers: [
        {
          step: cardOf("if", t`Condition`, t`Logic · Yes or no`, {
            icon: SplitIcon,
          }),
          line: t`Goes one way or the other on a rule.`,
        },
        {
          step: cardOf("wait", t`Wait`, t`Logic · For a while or until`, {
            icon: HourglassIcon,
          }),
          line: t`Waits for a time, or until a moment.`,
        },
        {
          step: cardOf("wait-for", t`Wait for a reply`, t`Logic · Wait for`, {
            icon: ClockIcon,
          }),
          line: t`Waits for an answer to the mail it sent, at most so long.`,
        },
        {
          step: cardOf("each", t`For each`, t`Logic · Repeat`, {
            icon: RepeatIcon,
          }),
          line: t`Does the next steps for every item, one by one.`,
        },
        {
          step: cardOf("approval", t`Ask for approval`, t`Logic · Approval`, {
            icon: UsersIcon,
          }),
          line: t`Someone says yes or no before it goes on.`,
        },
        {
          step: cardOf("try", t`If it fails`, t`Logic · Try`, {
            icon: TriangleAlertIcon,
          }),
          line: t`Tries again, or does something else when a step fails.`,
        },
        {
          step: cardOf("sub", t`Start another workflow`, t`Logic · Workflow`, {
            icon: WorkflowIcon,
          }),
          line: t`Runs a workflow of yours as one step.`,
          soon: true,
        },
      ],
    },
    {
      id: "act",
      name: t({ message: "Act", context: "a group of workflow actions" }),
      icon: PlayIcon,
      offers: [
        {
          step: cardOf("send-mail", t`Send an email`, t`Gmail · Action`, {
            logo: { logo: GmailLogo, name: "Gmail" },
          }),
          line: t`Sends from your account; replies come back to the run.`,
        },
        {
          step: cardOf(
            "exact",
            t`Look the supplier up in Exact`,
            t`Exact · Action`,
            { logo: { logo: ExactMark, name: "Exact" } }
          ),
          line: t`Finds a supplier by name or VAT number.`,
        },
        {
          step: cardOf("hubspot", t`Find a contact`, t`HubSpot · Action`, {
            logo: { logo: HubSpotLogo, name: "HubSpot" },
          }),
          line: t`Looks a person up by name or email.`,
        },
        {
          step: cardOf("files", t`Save a file`, t`Files · Action`, {
            icon: FileIcon,
          }),
          line: t`Keeps a file with the run, or from an app.`,
        },
        {
          step: cardOf(
            "http",
            t`Call an approved address`,
            t`HTTP connection · Action`,
            { icon: GlobeIcon }
          ),
          line: t`A web address an admin approved, nothing else.`,
        },
      ],
    },
    {
      id: "end",
      name: t({ message: "End", context: "a group of workflow endings" }),
      icon: CircleCheckIcon,
      offers: [
        {
          step: cardOf("result", t`Result`, t`End · What it returns`, {
            icon: CircleCheckIcon,
          }),
          line: t`What the workflow gives back when it is done.`,
        },
        {
          step: cardOf("raise", t`Stop with a reason`, t`End · Stop`, {
            icon: ShieldAlertIcon,
          }),
          line: t`Ends the run as failed, saying why.`,
        },
      ],
    },
  ];
};

/** A step's mark in a row: its orb, its app's logo, or its icon. */
const RowMark = ({ step }: { step: StageStep }) => {
  if (step.orb !== undefined) {
    return <Orb orb={step.orb} size="sm" />;
  }
  if (step.logo !== undefined) {
    return (
      <BrandIcon
        decorative
        logo={step.logo.logo}
        name={step.logo.name}
        size="xs"
        tile={false}
      />
    );
  }
  return <Icon icon={step.icon ?? ListIcon} />;
};

/** The arrow keys between a palette's rows. */
const arrows = (event: ReactKeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    return;
  }
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-offer] button"),
  ];
  const active = document.activeElement;
  const at = active instanceof HTMLElement ? rows.indexOf(active) : -1;
  const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (next !== undefined) {
    event.preventDefault();
    next.focus();
  }
};

/** An offer's row: a press adds it, a drag carries its card; one that is coming is quiet. */
const OfferRow = ({
  offer,
  palette,
  showLine,
}: {
  offer: Offer;
  palette: PaletteProps;
  /** Its line always, or only under the pointer and on focus. */
  showLine: "always" | "hover";
}) => {
  const { t } = useLingui();
  const [lit, setLit] = useState(false);
  const { line } = offer;
  const carry = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (offer.soon === true) {
      return;
    }
    palette.handleCarry({
      step: offer.step,
      x: event.clientX,
      y: event.clientY,
      pointer: event.pointerId,
    });
  };
  return (
    <div
      data-offer={offer.step.id}
      onBlur={() => {
        setLit(false);
      }}
      onFocus={() => {
        setLit(true);
      }}
      onPointerDown={carry}
      onPointerEnter={() => {
        setLit(true);
      }}
      onPointerLeave={() => {
        setLit(false);
      }}
    >
      <Item
        disabled={offer.soon}
        onClick={() => {
          palette.handleAdd(offer.step);
        }}
        size="xs"
      >
        <ItemMedia>
          <RowMark step={offer.step} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{offer.step.title}</ItemTitle>
          {offer.soon === true ? (
            <ItemDescription>{t`Coming · ${line}`}</ItemDescription>
          ) : null}
          {offer.soon !== true && (showLine === "always" || lit) ? (
            <ItemDescription>{offer.line}</ItemDescription>
          ) : null}
        </ItemContent>
      </Item>
    </div>
  );
};

/** A list of offers in a flat section. */
const OfferList = ({
  offers,
  label,
  palette,
  showLine = "hover",
}: {
  offers: Offer[];
  label: string;
  palette: PaletteProps;
  showLine?: "always" | "hover";
}) => (
  <ItemGroup aria-label={label}>
    {offers.map((offer) => (
      <OfferRow
        key={offer.step.id}
        offer={offer}
        palette={palette}
        showLine={showLine}
      />
    ))}
  </ItemGroup>
);

/** "Or ask Grasp": the composer takes focus. */
const AskGrasp = ({ palette }: { palette: PaletteProps }) => {
  const { t } = useLingui();
  return (
    <Item onClick={palette.handleAsk} size="xs" variant="muted">
      <ItemMedia>
        <Icon icon={WandSparklesIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Or ask Grasp`}</ItemTitle>
        <ItemDescription>{t`Say what should happen; Grasp adds the steps.`}</ItemDescription>
      </ItemContent>
    </Item>
  );
};

/** The palette's own head: its name in the panel's words and a close, one row, no banner. */
const Bar = ({ label, onClose }: { label: string; onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.bar)}>
      <span {...stylex.props(styles.barTitle)}>{label}</span>
      <Button
        aria-label={t`Close`}
        onClick={onClose}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/** The panel every palette but the rail stands in. */
const Panel = ({
  palette,
  children,
}: {
  palette: PaletteProps;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={t`Steps`} framed style={styles.panel}>
      <SidePanelContent>
        <Bar label={t`Steps`} onClose={palette.handleClose} />
        <div onKeyDown={arrows} role="presentation">
          {children}
        </div>
        <SidePanelSection flat title={t`Not here?`}>
          <AskGrasp palette={palette} />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** A group as a flat section, its count at the title's end. */
const GroupSection = ({
  group,
  palette,
}: {
  group: Group;
  palette: PaletteProps;
}) => {
  const { i18n } = useLingui();
  const ready = group.offers.filter((offer) => offer.soon !== true).length;
  return (
    <SidePanelSection
      action={
        <span {...stylex.props(styles.count)}>
          {new Intl.NumberFormat(i18n.locale).format(ready)}
        </span>
      }
      flat
      title={group.name}
    >
      <OfferList label={group.name} offers={group.offers} palette={palette} />
    </SidePanelSection>
  );
};

/** a. Lijst: every group, a count each, a row per step, its line on hover. */
const ListPalette = ({ palette }: { palette: PaletteProps }) => (
  <Panel palette={palette}>
    {useGroups().map((group) => (
      <GroupSection group={group} key={group.id} palette={palette} />
    ))}
  </Panel>
);

/** One connected app: its logo, and its starts and actions when opened. */
interface AppEntry {
  id: string;
  name: string;
  logo: IconData;
  connected: boolean;
  offers: Offer[];
}

/** The apps of this company, connected or not. */
const useApps = (): AppEntry[] => {
  const { t } = useLingui();
  const groups = useGroups();
  const offer = (id: string) =>
    groups.flatMap((group) => group.offers).find((each) => each.step.id === id);
  const found = (ids: string[]) =>
    ids.map(offer).filter((each) => each !== undefined);
  return [
    {
      id: "gmail",
      name: "Gmail",
      logo: GmailLogo,
      connected: true,
      offers: [
        ...found(["send-mail"]),
        {
          step: {
            id: "gmail-search",
            title: t`Search emails`,
            subtitle: t`Gmail · Action`,
            logo: { logo: GmailLogo, name: "Gmail" },
          },
          line: t`Finds messages by sender, words or date.`,
        },
      ],
    },
    {
      id: "m365",
      name: "Microsoft 365",
      logo: MicrosoftLogo,
      connected: true,
      offers: found(["connection"]),
    },
    {
      id: "exact",
      name: "Exact",
      logo: ExactMark,
      connected: true,
      offers: found(["exact"]),
    },
    {
      id: "hubspot",
      name: "HubSpot",
      logo: HubSpotLogo,
      connected: true,
      offers: found(["hubspot"]),
    },
    {
      id: "outlook",
      name: "Outlook",
      logo: OutlookMark,
      connected: false,
      offers: [],
    },
  ];
};

/** An app's row: its logo and name; opened, its steps; not connected, Connect. */
const AppRow = ({ app, palette }: { app: AppEntry; palette: PaletteProps }) => {
  const { t } = useLingui();
  if (!app.connected) {
    return (
      <Item size="xs">
        <ItemMedia>
          <BrandIcon
            decorative
            logo={app.logo}
            name={app.name}
            size="xs"
            tile={false}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{app.name}</ItemTitle>
          <ItemDescription>{t`Not connected`}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button size="xs" variant="outline">
            {t`Connect`}
          </Button>
        </ItemActions>
      </Item>
    );
  }
  return (
    <Collapsible defaultOpen={app.id === "gmail"}>
      <CollapsibleTrigger asChild>
        <button type="button" {...stylex.props(styles.trigger)}>
          <Item size="xs" style={styles.grow}>
            <ItemMedia>
              <BrandIcon
                decorative
                logo={app.logo}
                name={app.name}
                size="xs"
                tile={false}
              />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{app.name}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <span {...stylex.props(styles.chevron)}>
                <Icon icon={ChevronDownIcon} />
              </span>
            </ItemActions>
          </Item>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <OfferList
          label={app.name}
          offers={app.offers}
          palette={palette}
          showLine="always"
        />
      </CollapsibleContent>
    </Collapsible>
  );
};

/** b. Connectoren eerst: the apps first, each opening to its steps; then the built-in steps. */
const AppsPalette = ({ palette }: { palette: PaletteProps }) => {
  const { t } = useLingui();
  const groups = useGroups().filter((group) => group.id !== "act");
  return (
    <Panel palette={palette}>
      <SidePanelSection flat title={t`Connectors`}>
        <div>
          {useApps().map((app) => (
            <AppRow app={app} key={app.id} palette={palette} />
          ))}
        </div>
      </SidePanelSection>
      {groups.map((group) => (
        <GroupSection group={group} key={group.id} palette={palette} />
      ))}
    </Panel>
  );
};

/** c. Zoeken eerst: a search over every step, app action and agent, then recent and what often follows. */
const SearchPalette = ({ palette }: { palette: PaletteProps }) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const groups = useGroups();
  const all = groups.flatMap((group) => group.offers);
  const pick = (ids: string[]) =>
    ids
      .map((id) => all.find((each) => each.step.id === id))
      .filter((each) => each !== undefined);
  const words = query.trim().toLocaleLowerCase();
  const found = all.filter((offer) =>
    `${offer.step.title} ${offer.step.subtitle} ${offer.line}`
      .toLocaleLowerCase()
      .includes(words)
  );
  return (
    <Panel palette={palette}>
      <div {...stylex.props(styles.search)}>
        <InputGroup>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t`Search steps, app actions and agents`}
            onValueChange={setQuery}
            placeholder={t`Search steps, apps, agents`}
            value={query}
          />
        </InputGroup>
      </div>
      {words === "" ? (
        <>
          <SidePanelSection flat title={t`Recent`}>
            <OfferList
              label={t`Recent`}
              offers={pick(["exact", "approval"])}
              palette={palette}
            />
          </SidePanelSection>
          <SidePanelSection flat title={t`Often after this step`}>
            <OfferList
              label={t`Often after this step`}
              offers={pick(["if", "approval", "send-mail"])}
              palette={palette}
              showLine="always"
            />
          </SidePanelSection>
          {groups.map((group) => (
            <GroupSection group={group} key={group.id} palette={palette} />
          ))}
        </>
      ) : (
        <SidePanelSection flat title={t`Found`}>
          {found.length === 0 ? (
            <Text color="muted" size="sm">
              {t`Nothing by that name. Ask Grasp below instead.`}
            </Text>
          ) : (
            <OfferList
              label={t`Found`}
              offers={found}
              palette={palette}
              showLine="always"
            />
          )}
        </SidePanelSection>
      )}
    </Panel>
  );
};

/** d. Agents: the saved AI steps as orb rows; agents as steps, coming. */
const AgentsPalette = ({ palette }: { palette: PaletteProps }) => {
  const { t } = useLingui();
  const saved: Offer[] = [
    {
      step: {
        id: "reader",
        title: t`Invoice reader`,
        subtitle: t`AI step · Mistral Small`,
        orb: "door",
      },
      line: t`Reads the invoice and pulls out the supplier, amounts and VAT.`,
    },
    {
      step: {
        id: "vat",
        title: t`VAT check`,
        subtitle: t`AI step · Mistral Small`,
        orb: "approve",
      },
      line: t`Checks each invoice's VAT rate and amount against the rules.`,
    },
    {
      step: {
        id: "contracts",
        title: t`Contract reader`,
        subtitle: t`AI step · Sonnet 5.5`,
        orb: "silk",
      },
      line: t`Reads a contract and pulls out the term, notice and prices.`,
    },
  ];
  const agents: Offer[] = [
    {
      step: {
        id: "triage",
        title: t`Ticket triage`,
        subtitle: t`Agent`,
        orb: "glass",
      },
      line: t`Sorts each email and says what the customer needs.`,
      soon: true,
    },
    {
      step: {
        id: "purchasing",
        title: t`Purchasing agent`,
        subtitle: t`Agent`,
        orb: "bloom",
      },
      line: t`Orders what runs low and asks before it spends over €1,000.`,
      soon: true,
    },
    {
      step: {
        id: "mail",
        title: t`Mail answerer`,
        subtitle: t`Agent`,
        orb: "working",
      },
      line: t`Drafts an answer to each customer email for you to send.`,
      soon: true,
    },
  ];
  return (
    <Panel palette={palette}>
      <SidePanelSection
        action={
          <Button size="xs" variant="ghost">
            {t`New AI step`}
          </Button>
        }
        flat
        title={t`Saved AI steps`}
      >
        <OfferList
          label={t`Saved AI steps`}
          offers={saved}
          palette={palette}
          showLine="always"
        />
      </SidePanelSection>
      <SidePanelSection flat title={t`Agents`}>
        <OfferList
          label={t`Agents`}
          offers={agents}
          palette={palette}
          showLine="always"
        />
      </SidePanelSection>
    </Panel>
  );
};

/** e. Compact rail: the groups as a slim rail, each opening its flyout. */
const RailPalette = ({ palette }: { palette: PaletteProps }) => {
  const { t } = useLingui();
  const groups = useGroups();
  const [open, setOpen] = useState<string>("think");
  const shown = groups.find((group) => group.id === open);
  return (
    <div {...stylex.props(styles.railRoom)}>
      <div aria-label={t`Steps`} role="toolbar" {...stylex.props(styles.rail)}>
        {groups.map((group) => (
          <Button
            aria-label={group.name}
            aria-pressed={group.id === open}
            key={group.id}
            onClick={() => {
              setOpen(group.id);
            }}
            size="icon-sm"
            variant={group.id === open ? "secondary" : "ghost"}
          >
            <Icon icon={group.icon} />
          </Button>
        ))}
        <Button
          aria-label={t`Or ask Grasp`}
          onClick={palette.handleAsk}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={MessageCircleIcon} />
        </Button>
      </div>
      {shown === undefined ? null : (
        <SidePanel aria-label={shown.name} framed style={styles.flyout}>
          <SidePanelContent>
            <Bar label={shown.name} onClose={palette.handleClose} />
            <div onKeyDown={arrows} role="presentation">
              <OfferList
                label={shown.name}
                offers={shown.offers}
                palette={palette}
                showLine="always"
              />
            </div>
          </SidePanelContent>
        </SidePanel>
      )}
    </div>
  );
};

/** The palette a variant draws. */
export const StepPalette = ({
  variant,
  palette,
}: {
  variant: PaletteVariant;
  palette: PaletteProps;
}) => {
  if (variant === "connectoren") {
    return <AppsPalette palette={palette} />;
  }
  if (variant === "zoeken") {
    return <SearchPalette palette={palette} />;
  }
  if (variant === "agents") {
    return <AgentsPalette palette={palette} />;
  }
  if (variant === "rail") {
    return <RailPalette palette={palette} />;
  }
  return <ListPalette palette={palette} />;
};
