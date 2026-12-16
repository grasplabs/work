import { CollapsibleTrigger } from "@grasp-os/ui/components/collapsible";
import { ChevronDownIcon, Icon, ShieldAlertIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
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

import { productOf } from "../connections/products.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatDraftEventTime, formatDue, formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import type { CardCall } from "./approval-parts.tsx";
import { tellingOf } from "./held-summary.ts";
import type { Editing } from "./held-text.tsx";

// The head of a held call's card: the mark of the product it acts in, one
// line of what it is (who an email goes to and its subject; a call's
// sentence and the value that says most of it), the chevron that opens
// and closes the card, and at its end the one press it takes, or how it
// stands. It stays where it is through all of that: only its ground turns
// and its chevron, so nothing under the pointer moves.

const styles = stylex.create({
  head: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    // As tall as two of the card's corners, so a closed card is a pill,
    // and a press at its end lies in that corner, one step in.
    minHeight: space["12"],
    paddingInlineEnd: space["2"],
    borderRadius: space["6"],
    transitionProperty: "background-color",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // Open: a ground of its own over what it holds.
  open: {
    borderEndStartRadius: 0,
    borderEndEndRadius: 0,
    backgroundColor: colors.muted,
    boxShadow: `0 1px 0 ${colors.borderStrongColor}`,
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
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["2"],
    borderWidth: 0,
    borderRadius: space["6"],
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
    // How it stands is a smaller pill than a press: as far in as it is high.
    paddingInlineEnd: {
      default: 0,
      ":has(output)": space["1"],
    },
  },
});

/** The mark of where a call acts, named: nothing else of its card says so. */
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
  const { lead, rest } = useLine(call, editing);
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
    <div {...stylex.props(styles.head, open && styles.open)}>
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
