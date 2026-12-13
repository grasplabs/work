import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { CardBackdrop } from "../../frame/card-backdrop.tsx";
import type { SkillMiniature } from "./parse-skill-doc.ts";
import { skillCardMarker } from "./skill-card.stylex.ts";
import { styles } from "./styles.ts";

// A skill in the skills library (skills-page.tsx), as a piece of paper: one card holding a pocket
// in a thin matte, on the calm ground every card in Grasp stands on (frame/card-backdrop.tsx), and
// in it a miniature sheet of the skill's own instructions, legible and cropped by the pocket's
// foot, that glides up out of it under the pointer. Each earlier version is a 1px sheet's edge
// behind it, two at most, that fan up with it. A skill in use stands on an Evergreen ground; a
// draft (a proposal, a share that waits, a skill not added yet) on the warm draft ground, with its
// state as a pill beside its title, so the two part at a glance. Under the pocket only its title,
// that pill, and a description of two lines: everything else is the reader's
// (skill-doc-dialog.tsx).
//
// The card is one press (the title's button reaches over it) and one tab stop, with the "…" a
// second; the button's focus rings the card.

/** One action in the card's "…" menu. */
export type SkillCardAction = DropdownMenuMoreItem;

/** The miniature sheet in the pocket: a quiet label, a heading, and the instructions' first lines. */
const Sheet = ({
  label,
  heading,
  miniature,
  fallback,
  draft,
}: {
  label: string;
  heading: string;
  miniature: SkillMiniature | undefined;
  /** What it shows while its instructions aren't read: when to use it. */
  fallback: string | null | undefined;
  draft: boolean;
}) => {
  const lines =
    miniature === undefined || miniature.lines.length === 0
      ? [{ kind: "prose" as const, text: fallback ?? "" }].filter(
          ({ text }) => text !== ""
        )
      : miniature.lines;
  return (
    <div
      aria-hidden="true"
      {...stylex.props(styles.sheet, draft && styles.draftSheet)}
    >
      <div {...stylex.props(styles.sheetContent)}>
        <span {...stylex.props(styles.label, draft && styles.draftLabel)}>
          {label}
        </span>
        <span {...stylex.props(styles.miniHeading)}>
          {miniature?.heading ?? heading}
        </span>
        <span {...stylex.props(styles.rule)} />
        <ul {...stylex.props(styles.lines)}>
          {lines.map((line, index) => (
            <li
              // The lines are the instructions' own, in order; two may say the same.
              key={index}
              {...stylex.props(
                styles.line,
                line.kind === "bullet" ? styles.bullet : styles.prose
              )}
            >
              {line.text}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

/**
 * The two-line summary under a card's title: two lines high where cards stand side by side so
 * every card in a row stays one height; a detail line takes the first of the two rather than
 * adding a third.
 */
const Summary = ({
  id,
  detail,
  description,
}: {
  id: string;
  detail: ReactNode;
  description: string | null | undefined;
}) => {
  const described = typeof description === "string" && description !== "";
  if (detail === undefined) {
    return (
      <p
        aria-hidden={described ? undefined : true}
        id={described ? `${id}-description` : undefined}
        title={described ? description : undefined}
        {...stylex.props(styles.description, styles.twoLines)}
      >
        {description}
      </p>
    );
  }
  if (!described) {
    return (
      <div
        id={`${id}-detail`}
        {...stylex.props(styles.detail, styles.twoLines)}
      >
        {detail}
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.twoLines)}>
      <div id={`${id}-detail`} {...stylex.props(styles.detail)}>
        {detail}
      </div>
      <p
        id={`${id}-description`}
        title={description}
        {...stylex.props(styles.description, styles.oneLine)}
      >
        {description}
      </p>
    </div>
  );
};

/** A skill in the library: its miniature sheet in its pocket, its title and when to use it. */
export const SkillCard = ({
  seed,
  title,
  description,
  version,
  detail,
  draft = false,
  status,
  miniature,
  onOpen,
  actions,
}: {
  /** The skill's stable key in the library: the same skill always wears the same ground. */
  seed: string;
  /** The skill's name as people read it: the card's title, and the button that opens it. */
  title: string;
  /** When Grasp uses it, in its writer's words: clamped to two lines. */
  description?: string | null;
  /** The version in use, which its stacked edges count; null while none is. */
  version: number | null;
  detail?: ReactNode;
  /** Not in use yet (proposed, waiting for a decision, or not added): on the warm draft ground. */
  draft?: boolean;
  /** Where it stands, as a pill beside the title: a draft's state, or a skill that is retiring. */
  status?: ReactNode;
  /** Its instructions' heading and first lines, once read; until then its description stands in. */
  miniature?: SkillMiniature | undefined;
  /** Opens the skill to read. */
  onOpen: () => void;
  /** The actions in the "…" menu. */
  actions: readonly SkillCardAction[];
}) => {
  const { t } = useLingui();
  const id = useId();
  const described = typeof description === "string" && description !== "";
  const describedBy =
    [
      ...(status === undefined ? [] : [`${id}-status`]),
      ...(detail === undefined ? [] : [`${id}-detail`]),
      ...(described ? [`${id}-description`] : []),
    ].join(" ") || undefined;
  const earlier = version === null ? 0 : Math.min(Math.max(version - 1, 0), 2);
  const label =
    draft || version === null
      ? t({ message: "Draft", context: "a skill's miniature sheet" })
      : t({
          message: `Skill · v${version}`,
          context: "a skill's miniature sheet",
        });
  return (
    <article
      {...stylex.props(styles.card, skillCardMarker, draft && styles.draftCard)}
    >
      <div {...stylex.props(styles.pocket)}>
        <CardBackdrop seed={seed} tone={draft ? "draft" : "evergreen"} />
        {earlier >= 2 ? (
          <span
            aria-hidden="true"
            {...stylex.props(styles.edge, styles.edgeFar)}
          />
        ) : null}
        {earlier >= 1 ? (
          <span
            aria-hidden="true"
            {...stylex.props(styles.edge, styles.edgeNear)}
          />
        ) : null}
        <Sheet
          draft={draft}
          fallback={description}
          heading={title}
          label={label}
          miniature={miniature}
        />
      </div>
      <div {...stylex.props(styles.words)}>
        <div {...stylex.props(styles.titleRow)}>
          <h3 {...stylex.props(styles.heading)}>
            {/* A title cut short is whole in its tooltip. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-describedby={describedBy}
                  data-card-open=""
                  onClick={onOpen}
                  type="button"
                  {...stylex.props(styles.open)}
                >
                  {title}
                </button>
              </TooltipTrigger>
              <TooltipContent>{title}</TooltipContent>
            </Tooltip>
          </h3>
          {status === undefined ? null : (
            <span id={`${id}-status`} {...stylex.props(styles.status)}>
              {status}
            </span>
          )}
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
        <Summary description={description} detail={detail} id={id} />
      </div>
    </article>
  );
};

/** The library's grid: one to four cards a row, by the room it has; `empty` where it has none. */
export const SkillCardGrid = ({
  children,
  empty,
}: {
  children: ReactNode[];
  empty?: ReactNode;
}) => (
  <div {...stylex.props(styles.room)}>
    <div {...stylex.props(styles.grid)}>
      {children.length === 0 ? (
        <div {...stylex.props(styles.empty)}>{empty}</div>
      ) : (
        children
      )}
    </div>
  </div>
);
