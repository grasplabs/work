import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Separator } from "@grasp-os/ui/components/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  Icon,
  ArchiveIcon,
  BuildingIcon,
  CalendarIcon,
  CircleCheckIcon,
  CircleUserIcon,
  FileIcon,
  FileInvoiceIcon,
  GlobeIcon,
  HourglassIcon,
  InboxIcon,
  LinkIcon,
  MailIcon,
  PlayIcon,
  RepeatIcon,
  SearchIcon,
  SendIcon,
  SparklesIcon,
  SplitIcon,
  TagIcon,
  TextIcon,
  UsersIcon,
  WandSparklesIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";

import {
  GmailLogo,
  HubSpotLogo,
  MicrosoftLogo,
} from "../../connections/brand-logos.ts";
import { apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import type { PaletteProps, StageStep } from "./canvas-stage.tsx";

// The steps to add (concept/workflow-canvas only): one compact panel after
// the Nodes panel the person pointed to. A search on top, then the groups,
// each a quiet label with its count and a hairline to the row's end, and a row per step: a plain line icon,
// never an app's coloured logo (those stay on the canvas's cards), and its name, one line. Only steps the workflow format
// and core have today (.concept-shots/24-palettes/inventory.md); what would
// need a change is left out. Grasp never pays, so no payment step. A press adds a step at the end; a drag carries its compact
// card onto a line. Arrow keys move between the rows.
//
// Concentric: the panel is xl; its rows stand space-2 in, so their hover is
// xl − space-2.

/** One step to offer. */
export interface Offer {
  step: StageStep;
  /** One line on what it does, under the pointer. */
  line: string;
  /** The list's own mark when the card's is an app's logo: a plain line icon, as every row has. */
  icon?: IconData;
}

/** A group of offers. */
export interface Group {
  id: string;
  name: string;
  offers: Offer[];
}

// The panel's width: a step's name and its mark at a glance. Wider than Damsko's sidebar (15rem),
// narrower than its side panel (420px); Damsko has no token between them.
const PANEL_WIDTH = "15rem";

const styles = stylex.create({
  panel: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: PANEL_WIDTH,
    maxHeight: "100%",
    paddingBlock: space["2"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    boxShadow: `${shadow.lg}, inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
  },
  search: { paddingInline: space["2"], paddingBlock: space["2"] },
  list: {
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
    minHeight: 0,
    paddingInline: space["2"],
  },
  group: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    margin: 0,
    paddingInline: 0,
    borderInlineWidth: 0,
    borderBlockWidth: 0,
    paddingBlock: space["2"],
  },
  label: {
    display: "flex",
    float: "inline-start",
    width: "100%",
    boxSizing: "border-box",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space["2"],
    paddingBlock: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  count: { fontVariantNumeric: "tabular-nums" },
  // The rest of the label's row: Damsko's hairline through the words' middle.
  rule: { flexGrow: 1, flexBasis: 0, alignSelf: "center" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
    height: space["7"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: `calc(${radius.xl} - ${space["2"]})`,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.muted,
      ":focus-visible": colors.muted,
    },
    color: "inherit",
    font: "inherit",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    cursor: { default: "grab", ":disabled": "default" },
    outline: "none",
    transitionProperty: "background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    color: colors.mutedForeground,
    [iconVars.size]: size.iconSm,
  },
  name: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Asking Grasp instead: an action, quieter than the steps.
  ask: { color: colors.mutedForeground },
  foot: {
    paddingInline: space["2"],
    paddingBlockStart: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
});

/** A step's card. */
const cardOf = (
  id: string,
  title: string,
  subtitle: string,
  mark: { icon?: IconData; logo?: App }
): StageStep => ({ id, title, subtitle, ...mark });

/** The steps the platform has, in the groups a person thinks in. */
export const useStepGroups = (): Group[] => {
  const { t } = useLingui();
  const gmail: App = { name: "Gmail", logo: GmailLogo };
  const hubspot: App = { name: "HubSpot", logo: HubSpotLogo };
  const microsoft: App = { name: "Microsoft 365", logo: MicrosoftLogo };
  return [
    {
      id: "start",
      name: t({ message: "Start", context: "a group of workflow starts" }),
      offers: [
        {
          step: cardOf("schedule", t`On a schedule`, t`Start · Schedule`, {
            icon: CalendarIcon,
          }),
          line: t`Starts the workflow at set times, in your time zone.`,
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
            { logo: microsoft }
          ),
          line: t`Starts when a new message or file arrives in a connected account.`,
          icon: MailIcon,
        },
        {
          step: cardOf("webhook", t`From a webhook`, t`Start · Webhook`, {
            icon: LinkIcon,
          }),
          line: t`Another system calls an address an admin made.`,
        },
        {
          step: cardOf("hand", t`By hand or from a chat`, t`Start · By hand`, {
            icon: PlayIcon,
          }),
          line: t`Someone starts it, here or by asking Grasp.`,
        },
      ],
    },
    {
      id: "ai",
      name: t({ message: "Ask AI", context: "a group of AI workflow steps" }),
      offers: [
        {
          step: cardOf("ai", t`Ask AI`, t`Ask AI · One answer, in fields`, {
            icon: SparklesIcon,
          }),
          line: t`Reads what came in and answers in the fields you name.`,
        },
        {
          step: cardOf("sort", t`Sort into kinds`, t`Ask AI · Sort`, {
            icon: TagIcon,
          }),
          line: t`Puts each item in one of the kinds you give.`,
        },
        {
          step: cardOf("extract", t`Pull out data`, t`Ask AI · Pull out`, {
            icon: FileInvoiceIcon,
          }),
          line: t`Takes names, amounts and dates out of a text or file.`,
        },
        {
          step: cardOf("summary", t`Summarise`, t`Ask AI · Summarise`, {
            icon: TextIcon,
          }),
          line: t`Writes a short version of a long text.`,
        },
      ],
    },
    {
      id: "do",
      name: t({ message: "Do", context: "a group of workflow actions" }),
      offers: [
        {
          step: cardOf("send-mail", t`Send an email`, t`Do · Gmail`, {
            logo: gmail,
          }),
          line: t`Sends an email from your account, and replies come back to the run.`,
          icon: SendIcon,
        },
        {
          step: cardOf(
            "exact",
            t`Look the supplier up in Exact`,
            t`Do · Exact`,
            { logo: apps.exact }
          ),
          line: t`Finds a supplier by name or VAT number.`,
          icon: BuildingIcon,
        },
        {
          step: cardOf("hubspot", t`Find a contact`, t`Do · HubSpot`, {
            logo: hubspot,
          }),
          line: t`Looks a person up by name or email.`,
          icon: CircleUserIcon,
        },
        {
          step: cardOf("sendcloud", t`Create a shipment`, t`Do · Sendcloud`, {
            logo: apps.sendcloud,
          }),
          line: t`Makes a label for an order in Sendcloud.`,
          icon: ArchiveIcon,
        },
        {
          step: cardOf("files", t`Save a file`, t`Do · Files`, {
            icon: FileIcon,
          }),
          line: t`Keeps a file with the run, or from an app.`,
        },
        {
          step: cardOf(
            "http",
            t`Call an approved address`,
            t`Do · HTTP connection`,
            { icon: GlobeIcon }
          ),
          line: t`Calls a web address an admin approved, and nothing else.`,
        },
      ],
    },
    {
      id: "person",
      name: t({
        message: "Ask a person",
        context: "a group of workflow steps a person answers",
      }),
      offers: [
        {
          step: cardOf(
            "approval",
            t`Ask a person`,
            t`Ask a person · Approve or choose`,
            { icon: UsersIcon }
          ),
          line: t`Someone approves, chooses or fills something in before it goes on.`,
        },
      ],
    },
    {
      id: "flow",
      name: t({ message: "Flow", context: "a group of workflow steps" }),
      offers: [
        {
          step: cardOf("if", t`If`, t`If · Yes or no`, { icon: SplitIcon }),
          line: t`Goes one way or the other on a rule.`,
        },
        {
          step: cardOf("each", t`For each`, t`For each · Every item`, {
            icon: RepeatIcon,
          }),
          line: t`Does the steps inside once for every item.`,
        },
        {
          step: cardOf("wait", t`Wait`, t`Wait · For a time`, {
            icon: HourglassIcon,
          }),
          line: t`Waits for a time, or until something happens, at most so long.`,
        },
        {
          step: cardOf("end", t`End`, t`End · What it gives back`, {
            icon: CircleCheckIcon,
          }),
          line: t`Ends the workflow: at the end it says what it gives back, in a lane it stops and says why.`,
        },
      ],
    },
  ];
};

/**
 * The concept's sample apps' steps: a saved workflow's panel leaves them
 * out, as its organization may have none of them (the playground keeps
 * them, to show what an app's step looks like).
 */
const sampleSteps = new Set(["exact", "hubspot", "sendcloud"]);

/** The arrow keys between the rows. */
const arrows = (event: ReactKeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    return;
  }
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "[data-offer]:not(:disabled)"
    ),
  ];
  const active = document.activeElement;
  const at = active instanceof HTMLElement ? rows.indexOf(active) : -1;
  const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (next !== undefined) {
    event.preventDefault();
    next.focus();
  }
};

/** One row: its mark and its name; a press adds it, a drag carries its card. */
const Row = ({ offer, palette }: { offer: Offer; palette: PaletteProps }) => {
  const { step } = offer;
  const carry = (event: ReactPointerEvent<HTMLButtonElement>) => {
    palette.handleCarry({
      step,
      x: event.clientX,
      y: event.clientY,
      pointer: event.pointerId,
    });
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          data-offer={step.id}
          onClick={() => {
            palette.handleAdd(step);
          }}
          onPointerDown={carry}
          type="button"
          {...stylex.props(styles.row)}
        >
          <span {...stylex.props(styles.mark)}>
            <Icon icon={offer.icon ?? step.icon ?? SparklesIcon} />
          </span>
          <span {...stylex.props(styles.name)}>{step.title}</span>
        </button>
      </TooltipTrigger>
      {/* Beside the panel: the row spans it, so its end is the panel's. */}
      <TooltipContent side="right">{offer.line}</TooltipContent>
    </Tooltip>
  );
};

/** The steps panel. */
export const NodesPanel = ({
  palette,
  real = false,
}: {
  palette: PaletteProps;
  /** On a saved workflow: its real step kinds alone, no sample apps' steps. */
  real?: boolean;
}) => {
  const { t, i18n } = useLingui();
  const [query, setQuery] = useState("");
  const words = query.trim().toLocaleLowerCase();
  const groups = useStepGroups()
    .map((group) =>
      real
        ? {
            ...group,
            offers: group.offers.filter(
              (offer) => !sampleSteps.has(offer.step.id)
            ),
          }
        : group
    )
    .map((group) => ({
      ...group,
      offers: group.offers.filter((offer) =>
        `${offer.step.title} ${offer.step.subtitle} ${offer.line}`
          .toLocaleLowerCase()
          .includes(words)
      ),
    }))
    .filter((group) => group.offers.length > 0);
  const count = new Intl.NumberFormat(i18n.locale);
  return (
    <section
      aria-label={t`Steps`}
      data-nodes=""
      {...stylex.props(styles.panel)}
    >
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.title)}>{t`Steps`}</span>
        <Button
          aria-label={t`Close`}
          onClick={palette.handleClose}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </div>
      <div {...stylex.props(styles.search)}>
        <InputGroup>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t`Search steps and apps`}
            onValueChange={setQuery}
            placeholder={t`Search`}
            value={query}
          />
        </InputGroup>
      </div>
      <div
        onKeyDown={arrows}
        role="presentation"
        {...stylex.props(styles.list)}
      >
        {groups.map((group) => (
          <fieldset key={group.id} {...stylex.props(styles.group)}>
            <legend {...stylex.props(styles.label)}>
              {group.name}
              {/* A count only where there is something to count. */}
              {group.offers.length > 1 ? (
                <span {...stylex.props(styles.count)}>
                  {count.format(group.offers.length)}
                </span>
              ) : null}
              <Separator decorative style={styles.rule} />
            </legend>
            {group.offers.map((offer) => (
              <Row key={offer.step.id} offer={offer} palette={palette} />
            ))}
          </fieldset>
        ))}
      </div>
      <div {...stylex.props(styles.foot)}>
        <button
          onClick={palette.handleAsk}
          type="button"
          {...stylex.props(styles.row, styles.ask)}
        >
          <span {...stylex.props(styles.mark)}>
            <Icon icon={WandSparklesIcon} />
          </span>
          <span {...stylex.props(styles.name)}>{t`Or ask Grasp`}</span>
        </button>
      </div>
    </section>
  );
};
