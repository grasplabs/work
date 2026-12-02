import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  AppWindowIcon,
  CalendarIcon,
  CircleCheckIcon,
  ClockIcon,
  FileIcon,
  FileInvoiceIcon,
  GlobeIcon,
  HourglassIcon,
  Icon,
  InboxIcon,
  LinkIcon,
  PlayIcon,
  RepeatIcon,
  SearchIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  TagIcon,
  TextIcon,
  TriangleAlertIcon,
  UserSparklesIcon,
  UsersIcon,
  WandSparklesIcon,
  WorkflowIcon,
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
import { AppMark, apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import type { PaletteProps, StageStep } from "./canvas-stage.tsx";

// The steps to add (concept/workflow-canvas only): one compact panel after
// the Nodes panel the person pointed to. A search on top, then the groups,
// each a quiet label with its count and a row per step: its line icon or
// its app's own mark, and its name, one line. Only steps the workflow format
// and core have (.concept-shots/24-palettes/inventory.md); what needs a
// change says "Coming" and can't be dragged; Grasp never pays, so no
// payment step. A press adds a step at the end; a drag carries its compact
// card onto a line. Arrow keys move between the rows.
//
// Concentric: the panel is xl; its rows stand space-2 in, so their hover is
// xl − space-2.

/** One step to offer. */
interface Offer {
  step: StageStep;
  /** One line on what it does, under the pointer. */
  line: string;
  soon?: boolean;
}

/** A group of offers. */
interface Group {
  id: string;
  name: string;
  offers: Offer[];
}

const styles = stylex.create({
  panel: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: "17rem",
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
    borderBlockEndWidth: 0,
    paddingBlock: space["2"],
    borderBlockStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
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
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  count: { fontVariantNumeric: "tabular-nums", opacity: 0.7 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    height: space["8"],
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
  rowSoon: { color: colors.mutedForeground },
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 16,
    height: 16,
    color: colors.mutedForeground,
    [iconVars.size]: "16px",
  },
  name: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  soon: {
    flexShrink: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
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
const useGroups = (): Group[] => {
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
            { logo: microsoft }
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
      offers: [
        {
          step: cardOf("ai", t`AI step`, t`AI · One answer, in fields`, {
            icon: SparklesIcon,
          }),
          line: t`Reads what came in and answers in the fields you name.`,
        },
        {
          step: cardOf("sort", t`Sort into kinds`, t`AI · Sort`, {
            icon: TagIcon,
          }),
          line: t`Puts each item in one of the kinds you give.`,
        },
        {
          step: cardOf("extract", t`Pull out data`, t`AI · Pull out`, {
            icon: FileInvoiceIcon,
          }),
          line: t`Takes names, amounts and dates out of a text or file.`,
        },
        {
          step: cardOf("summary", t`Summarise`, t`AI · Summarise`, {
            icon: TextIcon,
          }),
          line: t`A short version of a long text.`,
        },
        {
          step: cardOf("agent", t`Let an agent do it`, t`Agent`, {
            icon: UserSparklesIcon,
          }),
          line: t`An agent with its own tools takes over a task.`,
          soon: true,
        },
      ],
    },
    {
      id: "logic",
      name: t({ message: "Logic", context: "a group of workflow steps" }),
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
      offers: [
        {
          step: cardOf("send-mail", t`Send an email`, t`Gmail · Action`, {
            logo: gmail,
          }),
          line: t`Sends from your account; replies come back to the run.`,
        },
        {
          step: cardOf(
            "exact",
            t`Look the supplier up in Exact`,
            t`Exact · Action`,
            { logo: apps.exact }
          ),
          line: t`Finds a supplier by name or VAT number.`,
        },
        {
          step: cardOf("hubspot", t`Find a contact`, t`HubSpot · Action`, {
            logo: hubspot,
          }),
          line: t`Looks a person up by name or email.`,
        },
        {
          step: cardOf(
            "sendcloud",
            t`Create a shipment`,
            t`Sendcloud · Action`,
            { logo: apps.sendcloud }
          ),
          line: t`Makes a label for an order in Sendcloud.`,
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
  const { t } = useLingui();
  const { step } = offer;
  const carry = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (offer.soon === true) {
      return;
    }
    palette.handleCarry({
      step,
      x: event.clientX,
      y: event.clientY,
      pointer: event.pointerId,
    });
  };
  return (
    <button
      data-offer={step.id}
      disabled={offer.soon}
      onClick={() => {
        palette.handleAdd(step);
      }}
      onPointerDown={carry}
      title={offer.line}
      type="button"
      {...stylex.props(styles.row, offer.soon === true && styles.rowSoon)}
    >
      <span {...stylex.props(styles.mark)}>
        {step.logo === undefined ? (
          <Icon icon={step.icon ?? SparklesIcon} />
        ) : (
          <AppMark app={step.logo} size="xs" />
        )}
      </span>
      <span {...stylex.props(styles.name)}>{step.title}</span>
      {offer.soon === true ? (
        <span {...stylex.props(styles.soon)}>{t`Coming`}</span>
      ) : null}
    </button>
  );
};

/** The steps panel. */
export const NodesPanel = ({ palette }: { palette: PaletteProps }) => {
  const { t, i18n } = useLingui();
  const [query, setQuery] = useState("");
  const words = query.trim().toLocaleLowerCase();
  const groups = useGroups()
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
              <span {...stylex.props(styles.count)}>
                {count.format(
                  group.offers.filter((offer) => offer.soon !== true).length
                )}
              </span>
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
          {...stylex.props(styles.row)}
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
