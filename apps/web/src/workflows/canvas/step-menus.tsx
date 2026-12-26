import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  EllipsisIcon,
  Icon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart } from "@ui-sdk/react/primitive";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { useAskInChat } from "../../chat/global-chat.tsx";
import { canvasBehaviour } from "./canvas-behaviour.ts";
import { useHovered } from "./canvas-hover.ts";
import type { HoverStore } from "./canvas-hover.ts";
import type { InsertAt, PlacedCard, PlacedRule } from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import type { Adding, Drawn } from "./drawn.ts";
import { ruleName } from "./path-control.tsx";
import { AddAt } from "./step-adders.tsx";
import { pathMove } from "./step-drag.ts";
import { isNamed } from "./step-words.ts";

// The menus of a step's card and of a path: moving, adding beside,
// duplicating and deleting.

/** The size of a card's menu button, and its room to the card's end. */
const MENU = 28;
const MENU_END = 6;

/** The menu of a card or a path at `box`, at its end: there while that is pointed at, open or focused. */
const MenuAt = ({
  box,
  step,
  name,
  editing,
  hover,
  style,
  chosenStyle,
  button,
  isHandedOn = false,
  onOpen,
  children,
}: {
  box: PlacedCard;
  /** What it is pointed at by. */
  step: string;
  name: string;
  editing: Adding;
  hover: HoverStore;
  style?: stylex.StyleXStyles;
  /** Over that while its step is open. */
  chosenStyle?: stylex.StyleXStyles;
  button?: RefObject<HTMLButtonElement | null>;
  /** What was picked opens something that takes the focus as this closes. */
  isHandedOn?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const pointed = useHovered(hover, (now) => now?.step === step);
  const [open, setOpen] = useState(false);
  const pointedAt = { stage: box.stage, step };
  const look = (chosen: boolean) =>
    stylex.props(
      styles.placed,
      styles.control,
      styles.cardMenu,
      style,
      chosen && chosenStyle,
      (pointed || open || chosen) && styles.shown,
      place.at(
        box.x + box.width - MENU - MENU_END,
        box.y + (box.height - MENU) / 2
      ),
      place.size(MENU, MENU)
    );
  return usePart(
    canvasBehaviour,
    "menu",
    { value: step },
    {
      onPointerEnter: () => {
        hover.set(pointedAt);
      },
      onPointerLeave: () => {
        hover.leave(pointedAt);
      },
      className: ({ chosen }) => look(chosen).className,
      style: ({ chosen }) => look(chosen).style,
      children: (
        <DropdownMenu
          onOpenChange={(next) => {
            setOpen(next);
            if (next) {
              onOpen?.();
            }
          }}
          open={open && !editing.locked}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={button}
              aria-label={t`More for ${name}`}
              disabled={editing.locked}
              focusableWhenDisabled
              size="icon-xs"
              // Its name would hang over the flow as the view moves.
              tooltip={false}
              variant="ghost"
            >
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            finalFocus={isHandedOn ? "none" : "trigger"}
          >
            {children}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
    "span"
  );
};

/**
 * The list of what to add at `at`, opened at once by a card's menu, where that
 * stands: the way to it where nothing points, so no `+` shows on a line.
 */
const AddFromMenu = ({
  at,
  card,
  label,
  editing,
  onLeave,
}: {
  at: InsertAt;
  card: PlacedCard;
  label: string;
  editing: Adding;
  /** Gives the focus back as the list closes. */
  onLeave: () => void;
}) => {
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    opener.current?.click();
  }, []);
  return (
    <AddAt at={at} editing={editing}>
      {() => (
        <button
          aria-label={label}
          onFocus={onLeave}
          ref={opener}
          tabIndex={-1}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.unseen,
            place.at(
              card.x + card.width - MENU - MENU_END,
              card.y + (card.height - MENU) / 2
            ),
            place.size(MENU, MENU)
          )}
        />
      )}
    </AddAt>
  );
};

/** A card's menu, at its end: ask Grasp about its step, add one before or after it, move, duplicate or delete it. */
export const CardMenu = ({
  before,
  after,
  addBefore,
  addAfter,
  card,
  name,
  editing,
  hover,
}: {
  card: PlacedCard;
  name: string;
  editing: Adding;
  hover: HoverStore;
  before?: DiagramTask;
  after?: DiagramTask;
  /** Where a step goes right before it and right after it; none where none can. */
  addBefore: InsertAt | undefined;
  addAfter: InsertAt | undefined;
}) => {
  const { t } = useLingui();
  const { task } = card;
  const ask = useAskInChat();
  const button = useRef<HTMLButtonElement>(null);
  // Where a step is being added from here, and what that says.
  const [adding, setAdding] = useState<{ at: InsertAt; label: string }>();
  return (
    <>
      {adding === undefined ? null : (
        <AddFromMenu
          at={adding.at}
          card={card}
          editing={editing}
          label={adding.label}
          onLeave={() => {
            button.current?.focus();
          }}
        />
      )}
      <MenuAt
        box={card}
        button={button}
        isHandedOn={adding !== undefined}
        onOpen={() => {
          setAdding(undefined);
        }}
        editing={editing}
        hover={hover}
        name={name}
        step={task.id}
      >
        {ask ? (
          <DropdownMenuItem
            icon={SparklesIcon}
            onSelect={() => {
              const { id } = task;
              ask(t`Change the step “${name}” (${id}) so that `, name);
            }}
          >{t`Ask Grasp`}</DropdownMenuItem>
        ) : null}
        {addBefore === undefined ? null : (
          <DropdownMenuItem
            icon={PlusIcon}
            onSelect={() => {
              setAdding({ at: addBefore, label: t`Add a step before ${name}` });
            }}
          >{t`Add step before`}</DropdownMenuItem>
        )}
        {addAfter === undefined ? null : (
          <DropdownMenuItem
            icon={PlusIcon}
            onSelect={() => {
              setAdding({ at: addAfter, label: t`Add a step after ${name}` });
            }}
          >{t`Add step after`}</DropdownMenuItem>
        )}
        {before && editing.onMove ? (
          <DropdownMenuItem
            icon={ArrowUpIcon}
            onSelect={() => editing.onMove?.(task, before)}
          >{t`Move up`}</DropdownMenuItem>
        ) : null}
        {after && editing.onMove ? (
          <DropdownMenuItem
            icon={ArrowDownIcon}
            onSelect={() => editing.onMove?.(task, after)}
          >{t`Move down`}</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          icon={CopyIcon}
          onSelect={() => {
            editing.onDuplicate(task);
          }}
        >
          {isNamed(task) ? t`Duplicate the whole choice` : t`Duplicate`}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={TrashIcon}
          onSelect={() => {
            editing.onDelete(task);
          }}
          variant="destructive"
        >
          {isNamed(task) ? t`Delete the whole choice` : t`Delete`}
        </DropdownMenuItem>
      </MenuAt>
    </>
  );
};

/** A path's menu: its places in the order for who doesn't carry it there. */
export const PathMenu = ({
  rule,
  drawn,
}: {
  rule: PlacedRule;
  drawn: Drawn;
}) => {
  const { t } = useLingui();
  const at = drawn.paths.get(rule.key);
  const move = pathMove(drawn, at);
  if (move === undefined || at === undefined || drawn.editing === undefined) {
    return null;
  }
  return (
    <MenuAt
      box={rule}
      editing={drawn.editing}
      hover={drawn.hover}
      name={ruleName(rule.task)}
      step={rule.key}
      chosenStyle={styles.pathMenuOpen}
      style={styles.pathMenu}
    >
      <DropdownMenuItem
        disabled={at.index === 0}
        icon={ArrowUpIcon}
        onSelect={() => {
          move(at.index - 1);
        }}
      >{t`Move up`}</DropdownMenuItem>
      <DropdownMenuItem
        disabled={at.index === at.count - 1}
        icon={ArrowDownIcon}
        onSelect={() => {
          move(at.index + 1);
        }}
      >{t`Move down`}</DropdownMenuItem>
    </MenuAt>
  );
};
