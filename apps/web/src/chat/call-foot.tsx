import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  Icon,
  PencilIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { productOf } from "../connections/products.ts";
import { DetailsPanel, EndsAt, nameOf, useMake } from "./approval-parts.tsx";
import type { CardCall } from "./approval-parts.tsx";
import { CardFoot } from "./chat-card.tsx";

// The foot of a held call's card: the one press that carries it out, then
// what a person does with the words themselves (copy them, change them,
// take the change back), all of one height; quietly at its end what it
// sends exactly and the no. Its details open under it, so what was
// pressed stays where it is.

const styles = stylex.create({
  root: { display: "grid", minWidth: 0 },
  tools: { display: "flex", alignItems: "center", gap: space["1"] },
  ends: { paddingInlineEnd: space["2"] },
  panel: { paddingBlockStart: space["3"] },
  chevron: {
    display: "inline-flex",
    transitionProperty: "rotate",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
    rotate: "0deg",
  },
  turned: { rotate: "180deg" },
});

/** The yes of a waiting call, in the words of what it makes. */
export const ApproveButton = ({
  call,
  onApprove,
  heldId,
  pausedBy,
}: {
  call: CardCall;
  onApprove: () => void;
  /** The line that says why it can only be declined, while it can. */
  heldId?: string;
  pausedBy: string | undefined;
}) => {
  const { t } = useLingui();
  const make = useMake(call.makes);
  const what = nameOf(call);
  const off = call.withheld !== undefined || pausedBy !== undefined;
  const why = [
    call.withheld === undefined ? undefined : heldId,
    pausedBy,
  ].filter((id) => id !== undefined);
  return (
    <Button
      aria-describedby={why.length === 0 ? undefined : why.join(" ")}
      aria-label={t`${make}: ${what}`}
      disabled={off}
      focusableWhenDisabled={off}
      onClick={() => {
        if (!off) {
          onApprove();
        }
      }}
      size="sm"
    >
      {make}
    </Button>
  );
};

/** The no of a waiting call. */
const DeclineButton = ({
  call,
  onDecline,
  pausedBy,
}: {
  call: CardCall;
  onDecline: () => void;
  pausedBy: string | undefined;
}) => {
  const { t } = useLingui();
  const what = nameOf(call);
  const paused = pausedBy !== undefined;
  return (
    <Button
      aria-describedby={pausedBy}
      aria-label={t`Decline: ${what}`}
      disabled={paused}
      focusableWhenDisabled={paused}
      onClick={() => {
        if (!paused) {
          onDecline();
        }
      }}
      size="sm"
      variant="ghost"
    >
      {t`Decline`}
    </Button>
  );
};

/** A small round press that is only its mark, named by its tooltip. */
const MarkButton = ({
  icon,
  label,
  onPress,
}: {
  icon: IconData;
  label: string;
  onPress: () => void;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        aria-label={label}
        onClick={onPress}
        size="icon-sm"
        variant="outline"
      >
        <Icon icon={icon} />
      </Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
);

/** Where a person finds what was made, in the product that has it. */
const OpenProduct = ({ call }: { call: CardCall }) => {
  const { t } = useLingui();
  const product = productOf(call.where.provider, call.makes);
  if (product === undefined || call.state.is !== "done") {
    return null;
  }
  const { name } = product;
  return (
    <Button asChild size="sm" variant="outline">
      <a href={product.opens} rel="noreferrer" target="_blank">
        {t`Open in ${name}`}
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  );
};

/** What the person does with a call's texts while they can: go to them, and take back what they changed. */
export interface FootEditing {
  onEdit?: () => void;
  onUndo?: () => void;
}

/** The answers to a waiting call, and what keeps them from being pressed. */
interface Answers {
  onApprove: () => void;
  onDecline: () => void;
  /** The line that says why it can only be declined, while it can. */
  heldId: string;
  pausedBy: string | undefined;
}

/**
 * The foot of `call`'s card: while it waits, its yes and its no
 * (`answers`); once decided, the way to what was made. `copy`: its words
 * to take elsewhere; `exact`: exactly what it sends, behind Details, open
 * or not as the card keeps it.
 */
export const CallFoot = ({
  call,
  answers,
  copy,
  editing,
  exact,
  details,
}: {
  call: CardCall;
  answers?: Answers;
  copy: string;
  editing: FootEditing;
  exact: string | undefined;
  details: { open: boolean; onChange: (open: boolean) => void };
}) => {
  const { t } = useLingui();
  const { open, onChange } = details;
  const what = nameOf(call);
  const more = call.summary?.more ?? 0;
  const { onEdit, onUndo } = editing;
  let toggle: ReactNode = null;
  if (exact !== undefined) {
    toggle = (
      <CollapsibleTrigger asChild>
        <Button
          aria-label={
            more > 0 ? t`Details: ${what}, ${more} more` : t`Details: ${what}`
          }
          size="sm"
          variant="ghost"
        >
          {more > 0 ? t`Details · ${more} more` : t`Details`}
          <span {...stylex.props(styles.chevron, open && styles.turned)}>
            <Icon icon={ChevronDownIcon} />
          </span>
        </Button>
      </CollapsibleTrigger>
    );
  }
  return (
    <Collapsible onOpenChange={onChange} open={open}>
      <div {...stylex.props(styles.root)}>
        <CardFoot
          end={
            <>
              {call.endsAt === undefined || answers === undefined ? null : (
                <span {...stylex.props(styles.ends)}>
                  <Text as="span" color="muted" size="sm">
                    <EndsAt at={call.endsAt} />
                  </Text>
                </span>
              )}
              {toggle}
              {answers === undefined ? null : (
                <DeclineButton call={call} {...answers} />
              )}
            </>
          }
        >
          {answers === undefined ? (
            <OpenProduct call={call} />
          ) : (
            <ApproveButton call={call} {...answers} />
          )}
          <span {...stylex.props(styles.tools)}>
            {copy === "" ? null : (
              <CopyButton
                aria-label={t`Copy: ${what}`}
                value={copy}
                variant="outline"
              />
            )}
            {onEdit === undefined ? null : (
              <MarkButton
                icon={PencilIcon}
                label={t`Edit: ${what}`}
                onPress={onEdit}
              />
            )}
            {onUndo === undefined ? null : (
              <MarkButton
                icon={UndoIcon}
                label={t`Undo your changes: ${what}`}
                onPress={onUndo}
              />
            )}
          </span>
        </CardFoot>
        {exact === undefined ? null : (
          <CollapsibleContent>
            <div {...stylex.props(styles.panel)}>
              <DetailsPanel exact={exact} technical={call.technical} />
            </div>
          </CollapsibleContent>
        )}
      </div>
    </Collapsible>
  );
};
