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

// Keep editing and disclosure controls apart from the decision. Opening
// Details below them keeps focus and the answers in place.
const styles = stylex.create({
  more: { marginInlineStart: "auto" },
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
  },
  ends: { justifySelf: "end" },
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
const ApproveButton = ({
  call,
  onApprove,
  what,
  heldId,
  invalidId,
  pausedBy,
}: {
  call: CardCall;
  onApprove: () => void;
  what: string;
  /** The line that says why it can only be declined, while it can. */
  heldId?: string;
  invalidId: string | undefined;
  pausedBy: string | undefined;
}) => {
  const { t } = useLingui();
  const action = useMake(call.draft?.kind ?? call.makes);
  const make = call.appWrite === true ? t`Apply` : action;
  const off =
    call.withheld !== undefined ||
    pausedBy !== undefined ||
    invalidId !== undefined;
  const why = [
    call.withheld === undefined ? undefined : heldId,
    pausedBy,
    invalidId,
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
      aria-label={t`Cancel: ${what}`}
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
      {t`Cancel`}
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
        variant="ghost"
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
    <Button asChild size="sm" variant="ghost">
      <a href={product.opens} rel="noreferrer" target="_blank">
        {t`Open in ${name}`}
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  );
};

/** The answers to a waiting call, and what keeps them from being pressed. */
interface Answers {
  onApprove: () => void;
  what: string;
  onDecline: () => void;
  /** The line that says why it can only be declined, while it can. */
  heldId: string;
  invalidId: string | undefined;
  pausedBy: string | undefined;
}

/** The decision comes first. Opening Details leaves it in place. */
export const DraftFoot = ({
  primary,
  cancel,
  copy,
  name,
  children,
  more = 0,
  onUndo,
  details,
}: {
  primary: ReactNode;
  cancel: ReactNode;
  copy: string;
  name: string;
  children: ReactNode;
  more?: number;
  onUndo?: (() => void) | undefined;
  details: { open: boolean; onChange: (open: boolean) => void };
}) => {
  const { t } = useLingui();
  const { open, onChange } = details;
  let toggle: ReactNode = null;
  if (children !== null) {
    toggle = (
      <CollapsibleTrigger asChild>
        <Button
          aria-label={
            more > 0 ? t`Details: ${name}, ${more} more` : t`Details: ${name}`
          }
          size="sm"
          style={styles.more}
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
    <Collapsible fitContent variant="plain" onOpenChange={onChange} open={open}>
      <div {...stylex.props(styles.tools)}>
        {primary}
        {cancel}
        {onUndo === undefined ? null : (
          <MarkButton
            icon={UndoIcon}
            label={t`Undo your changes: ${name}`}
            onPress={onUndo}
          />
        )}
        {toggle}
        {copy === "" ? null : (
          <CopyButton
            aria-label={t`Copy: ${name}`}
            style={toggle === null ? styles.more : undefined}
            value={copy}
          />
        )}
      </div>
      {children === null ? null : (
        <CollapsibleContent>
          <div {...stylex.props(styles.panel)}>{children}</div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
};

export const CallFoot = ({
  call,
  answers,
  copy,
  onUndo,
  exact,
  details,
}: {
  call: CardCall;
  answers?: Answers;
  copy: string;
  onUndo: (() => void) | undefined;
  exact: string | undefined;
  details: { open: boolean; onChange: (open: boolean) => void };
}) => (
  <>
    {call.endsAt === undefined || answers === undefined ? null : (
      <Text as="span" color="muted" size="xs" style={styles.ends}>
        <EndsAt at={call.endsAt} />
      </Text>
    )}
    <DraftFoot
      name={nameOf(call)}
      primary={
        answers === undefined ? (
          <OpenProduct call={call} />
        ) : (
          <ApproveButton call={call} {...answers} />
        )
      }
      cancel={
        answers === undefined ? null : (
          <DeclineButton call={call} {...answers} />
        )
      }
      copy={copy}
      more={call.summary?.more ?? 0}
      details={details}
      onUndo={onUndo}
    >
      {exact === undefined ? null : (
        <DetailsPanel exact={exact} technical={call.technical} />
      )}
    </DraftFoot>
  </>
);
