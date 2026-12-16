import { CollapsibleTrigger } from "@grasp-os/ui/components/collapsible";
import { ChevronDownIcon, Icon, ShieldAlertIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { productOf } from "../connections/products.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatDraftEventTime, formatDue, formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import type { CardCall } from "./approval-parts.tsx";
import { tellingOf } from "./held-summary.ts";
import type { Editing } from "./held-text.tsx";

// Show the action and account above the open draft. When collapsed,
// identify it by recipient and subject, event time or most telling value.
const styles = stylex.create({
  head: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    minHeight: space["12"],
    paddingInlineEnd: space["2"],
  },
  // The line, the whole of it a press where there is something to open.
  line: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    flexGrow: 1,
    gap: space["2"],
    minWidth: 0,
    minHeight: space["12"],
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
    borderWidth: 0,
    borderRadius: radius.xl,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
  },
  press: { cursor: "pointer" },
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
    paddingInlineEnd: {
      default: 0,
      ":has(output)": space["1"],
    },
  },
});

/** The mark of where a call acts, named even when closed. */
const WhereMark = ({ call: { where, makes } }: { call: CardCall }) => {
  const product = productOf(where.provider, makes);
  return (
    <span {...stylex.props(styles.mark)}>
      <ProviderMark
        decorative={false}
        id={product?.brand ?? where.provider}
        logo={product === undefined ? where.logo : null}
        name={where.name}
        size="xs"
      />
    </span>
  );
};

/** A call on one line: what it is first, then what tells it from another like it. */
const useLine = (
  call: CardCall,
  editing: Editing,
  open: boolean
): { lead: string; rest: string | undefined } => {
  const { t } = useLingui();
  const minute = useMinute();
  const { draft } = call;
  if (open) {
    return {
      lead: call.what,
      rest:
        call.where.provider === "" || call.appWrite === true
          ? undefined
          : (productOf(call.where.provider, call.makes)?.name ??
            call.where.name),
    };
  }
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
  if (draft.kind === "email") {
    const [first = ""] = draft.to;
    const others = draft.to.length + draft.cc.length + draft.bcc.length - 1;
    return {
      lead: others === 0 ? t`To ${first}` : t`To ${first} +${others}`,
      rest: editing.now(places.subject, draft.subject),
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
    draft.due === undefined ? undefined : formatDue(draft.due, minute);
  return {
    lead: editing.now(places.title, draft.title),
    rest: due === undefined ? undefined : t`Due ${due}`,
  };
};

/**
 * The head of `call`'s card. `open`: whether the card is, where there is
 * something to open (`opens`); `end`: the press it takes while closed, or
 * how it stands.
 */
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
  end?: ReactNode;
}) => {
  const { t } = useLingui();
  const { lead, rest } = useLine(call, editing, open);
  const line = (
    <>
      <WhereMark call={call} />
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
      {call.name === undefined ? null : (
        <span {...stylex.props(visuallyHidden)}>{call.name}</span>
      )}
    </>
  );
  return (
    <div {...stylex.props(styles.head)}>
      {opens ? (
        <CollapsibleTrigger asChild>
          <button
            type="button"
            {...stylex.props(styles.line, styles.press, focusRingInset)}
          >
            {line}
            {open || call.warning === undefined ? null : (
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
      <span {...stylex.props(styles.end)}>{end}</span>
    </div>
  );
};
