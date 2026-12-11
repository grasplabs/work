import { Badge } from "@grasp-os/ui/components/badge";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, LockIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

import { CardBackdrop } from "../../frame/card-backdrop.tsx";
import { sourceCardMarker } from "./source-card.stylex.ts";
import { SourceMark } from "./source-mark.tsx";
import type { SheetAnatomy, SourceFormat } from "./source-mark.tsx";
import { anatomy as anatomyStyles, styles } from "./styles.ts";

// A source on the Sources page's shelf (sources-page.tsx), as a piece of
// paper, in the skill card's craft: one white card holding a pocket in a thin
// matte, its ground a calm wash of its own (an amber one when it needs
// attention, with how it stands in the corner), and in it a miniature sheet
// of the source, cropped by the pocket's foot, that glides up out of it under
// the pointer. The sheet opens on its format's mark (source-mark.tsx) beside
// its title, a lock at its end when only the person may read it, and says what
// the shelf knows of it,
// nothing made up; under that, its format's anatomy in faint bars (a page of
// prose, a table, a slide or a thread), so the paper reads as what it is
// without inventing a word. Under the pocket, its title and one line of when
// and for whom.
//
// The card is one press (the title's control reaches over it) and one tab
// stop, with the "…" a second; the control's focus rings the card. The sheet
// is drawn for the eye; the control is described by its lines.

/** One action in the card's "…" menu. */
export type SourceCardAction = DropdownMenuMoreItem;

/** What opening the card does: runs `onOpen`, or follows to a note of the Brain. */
export type SourceCardOpen = { onOpen: () => void } | { noteId: string };

/** The widths of a page's lines of prose, as a printed page runs. */
const proseLines = [
  ["1", anatomyStyles.line88],
  ["2", anatomyStyles.line96],
  ["3", anatomyStyles.line74],
  ["4", anatomyStyles.line92],
  ["5", anatomyStyles.line60],
] as const;

/** A table's three columns and three rows under its header. */
const columns = ["a", "b", "c"] as const;
const rows = ["1", "2", "3"] as const;

/** A thread's notes, each a bar of its own width. */
const notes = [
  ["1", anatomyStyles.line88],
  ["2", anatomyStyles.line74],
  ["3", anatomyStyles.line60],
] as const;

/** The sheet's anatomy under its words, in faint bars: drawn for the eye, never words. */
const Anatomy = ({ anatomy }: { anatomy: SheetAnatomy }) => {
  switch (anatomy) {
    case "prose": {
      return (
        <span {...stylex.props(anatomyStyles.prose)}>
          {proseLines.map(([key, width]) => (
            <span key={key} {...stylex.props(anatomyStyles.bar, width)} />
          ))}
        </span>
      );
    }
    case "table": {
      return (
        <span {...stylex.props(anatomyStyles.table)}>
          {columns.map((column) => (
            <span
              key={`head-${column}`}
              {...stylex.props(anatomyStyles.cell, anatomyStyles.headCell)}
            />
          ))}
          {rows.flatMap((row) =>
            columns.map((column) => (
              <span
                key={`${row}-${column}`}
                {...stylex.props(anatomyStyles.cell)}
              >
                <span
                  {...stylex.props(
                    anatomyStyles.bar,
                    column === "a" ? anatomyStyles.line74 : anatomyStyles.line60
                  )}
                />
              </span>
            ))
          )}
        </span>
      );
    }
    case "slide": {
      return (
        <span {...stylex.props(anatomyStyles.slide)}>
          <span
            {...stylex.props(anatomyStyles.bar, anatomyStyles.slideTitle)}
          />
          <span {...stylex.props(anatomyStyles.slideBlocks)}>
            <span {...stylex.props(anatomyStyles.block)} />
            <span {...stylex.props(anatomyStyles.block)} />
          </span>
        </span>
      );
    }
    case "picture": {
      return (
        <span {...stylex.props(anatomyStyles.picture)}>
          <span {...stylex.props(anatomyStyles.sun)} />
          <span {...stylex.props(anatomyStyles.hill)} />
        </span>
      );
    }
    case "thread": {
      return (
        <span {...stylex.props(anatomyStyles.thread)}>
          <span {...stylex.props(anatomyStyles.strip)} />
          {notes.map(([key, width]) => (
            <span key={key} {...stylex.props(anatomyStyles.note)}>
              <span {...stylex.props(anatomyStyles.dot)} />
              <span {...stylex.props(anatomyStyles.bar, width)} />
            </span>
          ))}
        </span>
      );
    }
    default: {
      return anatomy satisfies never;
    }
  }
};

/** A source on the shelf: its sheet in its pocket, its title, and when and for whom. */
export const SourceCard = ({
  id,
  title,
  format,
  lines,
  meta,
  personal = false,
  attention,
  open,
  actions,
  onPreload,
}: {
  /** The source's stable id: picks its pocket's wash. */
  id: string;
  /** Its name as people read it: the card's title, and the control that opens it. */
  title: string;
  /** Its format: the mark on the sheet and the sheet's anatomy. */
  format: SourceFormat;
  /** What is known of it, a line each, on the sheet. */
  lines: readonly string[];
  /** When, and for whom, under the title. */
  meta: string;
  /** Whether only the person may read it: a lock at the end of the sheet's heading. */
  personal?: boolean;
  /** How it stands when it needs attention, in the pocket's corner on an amber ground. */
  attention?: string | undefined;
  open: SourceCardOpen;
  /** The actions in the "…" menu. */
  actions: readonly SourceCardAction[];
  /** Starts loading what opens it, as the pointer or focus comes to the card (its opener covers it). */
  onPreload?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const described = `${useId()}-sheet`;
  const opener =
    "noteId" in open ? (
      <Link
        aria-describedby={described}
        data-card-open=""
        onFocus={onPreload}
        onMouseEnter={onPreload}
        params={{ noteId: open.noteId }}
        to="/brain/$noteId"
        {...stylex.props(styles.open)}
      >
        {title}
      </Link>
    ) : (
      <button
        aria-describedby={described}
        data-card-open=""
        onClick={() => {
          open.onOpen();
        }}
        onFocus={onPreload}
        onMouseEnter={onPreload}
        type="button"
        {...stylex.props(styles.open)}
      >
        {title}
      </button>
    );
  return (
    <article {...stylex.props(styles.card, sourceCardMarker)}>
      <div {...stylex.props(styles.pocket)}>
        <CardBackdrop
          seed={id}
          tone={attention === undefined ? "evergreen" : "draft"}
        />
        <div aria-hidden="true" {...stylex.props(styles.sheet)}>
          <div id={described} {...stylex.props(styles.sheetContent)}>
            <span {...stylex.props(styles.head)}>
              <SourceMark format={format} />
              <span {...stylex.props(styles.miniHeading)}>{title}</span>
              {personal ? (
                <span data-lock="" {...stylex.props(styles.lock)}>
                  <Icon icon={LockIcon} />
                </span>
              ) : null}
            </span>
            <span {...stylex.props(styles.rule)} />
            {lines.length === 0 ? null : (
              <ul {...stylex.props(styles.lines)}>
                {lines.map((line) => (
                  <li key={line} {...stylex.props(styles.line)}>
                    {line}
                  </li>
                ))}
              </ul>
            )}
            <Anatomy anatomy={format.anatomy} />
          </div>
        </div>
        {attention === undefined ? null : (
          <span {...stylex.props(styles.status)}>
            <Badge size="sm" variant="warning">
              {attention}
            </Badge>
          </span>
        )}
      </div>
      <div {...stylex.props(styles.words)}>
        <div {...stylex.props(styles.titleRow)}>
          <h3 {...stylex.props(styles.heading)}>
            {/* A title cut short is whole in its tooltip. */}
            <Tooltip>
              <TooltipTrigger asChild>{opener}</TooltipTrigger>
              <TooltipContent>{title}</TooltipContent>
            </Tooltip>
          </h3>
          {actions.length === 0 ? null : (
            <span {...stylex.props(styles.more)}>
              <DropdownMenuMore
                aria-label={t`More, ${title}`}
                items={actions}
                size="icon-xs"
              />
            </span>
          )}
        </div>
        <p {...stylex.props(styles.meta)}>{meta}</p>
      </div>
    </article>
  );
};

/** The shelf's grid: one to four cards a row, by the room it has. */
export const SourceCardGrid = ({
  cards,
}: {
  cards: readonly { key: string; card: ReactNode }[];
}) => (
  <ul {...stylex.props(styles.grid)}>
    {cards.map(({ key, card }) => (
      <li key={key} {...stylex.props(styles.cell)}>
        {card}
      </li>
    ))}
  </ul>
);
