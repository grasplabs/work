import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { CollapsibleTrigger } from "@grasp-os/ui/components/collapsible";
import { ChevronDownIcon, Icon, ShieldAlertIcon } from "@grasp-os/ui/lib/icons";
import { focusCarrier, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { JiraLogo } from "../../connections/brand-logos.ts";
import { brands, isBrand } from "../../connections/brands.ts";
import { ProviderMark } from "../../connections/provider-mark.tsx";
import { logoOf } from "../../connections/saved-logos.ts";
import { formatDraftEventTime, formatDue, formatList } from "../../format.ts";
import { BrandGitHub, BrandSlack, BrandTeams } from "../../frame/brands.ts";
import { useMinute } from "../../hooks/use-minute.ts";
import { DraftBadge } from "./approval-parts.tsx";
import type { CardCall } from "./approval-parts.tsx";
import { productOf } from "./call-products.ts";
import { tellingOf } from "./held-summary.ts";
import type { Editing } from "./held-text.tsx";

const styles = stylex.create({
  head: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    minHeight: size.controlLg,
    borderRadius: `calc(${space["4"]} - ${size.hairline})`,
    // The trigger covers the whole header, including the status beside it.
    outline: {
      default: "none",
      ":has(> button:focus-visible:not([data-focus-pointer]))": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    position: "relative",
    paddingInlineEnd: space["3"],
  },
  separated: {
    borderEndStartRadius: 0,
    borderEndEndRadius: 0,
    backgroundColor: colors.muted,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The line, the whole of it a press where there is something to open.
  line: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    flexGrow: 1,
    gap: space["2"],
    minWidth: 0,
    alignSelf: "stretch",
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
  },
  press: {
    cursor: "pointer",
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  words: {
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  lead: { fontWeight: font.weightMedium, color: colors.foreground },
  rest: { color: colors.mutedForeground },
  mark: { display: "inline-flex", flexShrink: 0 },
  warning: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.warning,
  },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "rotate",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
    rotate: "0deg",
  },
  turned: { rotate: "180deg" },
  end: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
  },
});

// Use local vector artwork at its natural contrast, including the marks
// shared with sign-in and chat. Catalog artwork covers other connectors.
const suites = new Map([
  ["microsoft 365", "microsoft"],
  ["google workspace", "google"],
]);
const chatMarks = new Map([
  ["slack", BrandSlack],
  ["teams", BrandTeams],
  ["microsoft-teams", BrandTeams],
  ["microsoftteams", BrandTeams],
  ["github", BrandGitHub],
  ["jira", JiraLogo],
  ["microsoft teams", BrandTeams],
]);

export const DraftMark = ({
  where,
  makes,
}: {
  where: CardCall["where"];
  makes?: CardCall["makes"];
}) => {
  const idOfProvider = where.provider.toLowerCase();
  const provider = suites.get(idOfProvider) ?? idOfProvider;
  const product = productOf(provider, makes);
  const id = product?.brand ?? provider;
  const logo = isBrand(id) ? brands[id].logo : chatMarks.get(id);
  return logo === undefined || logoOf(id, null) !== null ? (
    <ProviderMark
      decorative={false}
      id={id}
      logo={where.logo}
      name={where.name}
      size="xs"
    />
  ) : (
    <BrandIcon logo={logo} name={where.name} tile={false} />
  );
};

/** A call on one line: what it is first, then what tells it from another like it. */
const useLine = (
  call: CardCall,
  editing: Editing
): { lead: string; rest: string | undefined } => {
  const { t } = useLingui();
  const minute = useMinute();
  const { draft } = call;
  if (draft === undefined) {
    return {
      lead: call.what,
      rest:
        call.summary === undefined || call.addresses !== undefined
          ? undefined
          : tellingOf(
              {
                ...call.summary,
                rows: call.summary.rows.map((row) =>
                  row.value.kind === "text"
                    ? {
                        ...row,
                        value: {
                          kind: "text",
                          text: editing.now(row.place, row.value.text),
                        },
                      }
                    : row
                ),
              },
              formatList
            ),
    };
  }
  const { places } = draft;
  if (draft.kind === "message") {
    return { lead: draft.target, rest: editing.now(places.body, draft.body) };
  }
  if (draft.kind === "email") {
    const to = editing.to?.emails ?? draft.to;
    const [first] = to;
    const rest = editing.now(places.subject, draft.subject);
    if (first === undefined) {
      return { lead: t`Add recipient`, rest };
    }
    const others = to.length + draft.cc.length + draft.bcc.length - 1;
    return {
      lead: others === 0 ? t`To ${first}` : t`To ${first} +${others}`,
      rest,
    };
  }
  if (draft.kind === "event") {
    return {
      lead: editing.now(places.title, draft.title),
      rest: formatDraftEventTime(
        draft.start,
        draft.end,
        draft.allDay,
        draft.timeZone,
        minute
      ).when,
    };
  }
  const due =
    draft.kind === "task" && draft.due !== undefined
      ? formatDue(draft.due, minute)
      : undefined;
  const team = call.summary?.rows.find(
    (row) => row.key === "team" || row.key === "project"
  )?.value;
  const when = due === undefined ? undefined : t`Due ${due}`;
  return {
    lead: editing.now(places.title, draft.title),
    rest: team?.kind === "text" ? team.text : when,
  };
};

export const DraftHead = ({
  lead,
  rest,
  mark,
  name,
  warning = false,
  opens = true,
  open,
  end,
}: {
  lead: string;
  rest?: string | undefined;
  mark: ReactNode;
  name?: string | undefined;
  warning?: boolean;
  opens?: boolean;
  open: boolean;
  end?: ReactNode;
}) => {
  const { t } = useLingui();
  const line = (
    <>
      <span {...stylex.props(styles.mark)}>{mark}</span>
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.lead)}>{lead}</span>
        {rest === undefined || rest === "" ? null : (
          <span {...stylex.props(styles.rest)}>
            {" · "}
            {rest}
          </span>
        )}
      </span>
      {/* Two calls that read alike are told apart by their place. */}
      {name === undefined ? null : (
        <span {...stylex.props(visuallyHidden)}>{name}</span>
      )}
    </>
  );
  return (
    <div {...stylex.props(styles.head, open && styles.separated)}>
      {opens ? (
        <CollapsibleTrigger asChild>
          <button
            type="button"
            {...stylex.props(styles.line, styles.press, focusCarrier)}
          >
            {line}
            {open || !warning ? null : (
              <span {...stylex.props(styles.warning)}>
                <Icon icon={ShieldAlertIcon} />
                <span
                  {...stylex.props(visuallyHidden)}
                >{t`Has a warning`}</span>
              </span>
            )}
            <span
              aria-hidden="true"
              {...stylex.props(styles.chevron, open && styles.turned)}
            >
              <Icon icon={ChevronDownIcon} />
            </span>
          </button>
        </CollapsibleTrigger>
      ) : (
        <div {...stylex.props(styles.line)}>{line}</div>
      )}
      <span {...stylex.props(styles.end)}>
        {end ?? <DraftBadge>{t`Draft`}</DraftBadge>}
      </span>
    </div>
  );
};

export const CallHead = ({
  call,
  editing,
  opens,
  open,
  end,
}: {
  call: CardCall;
  editing: Editing;
  opens: boolean;
  open: boolean;
  end: ReactNode;
}) => {
  const { lead, rest } = useLine(call, editing);
  return (
    <DraftHead
      lead={lead || call.what}
      rest={rest}
      open={open}
      opens={opens}
      mark={<DraftMark where={call.where} makes={call.makes} />}
      name={call.name}
      warning={call.warning !== undefined || call.withheld !== undefined}
      end={end}
    />
  );
};
