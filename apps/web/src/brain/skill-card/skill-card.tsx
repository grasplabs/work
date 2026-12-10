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

import type { SkillMiniature } from "./parse-skill-doc.ts";
import { skillCardMarker } from "./skill-card.stylex.ts";
import { styles } from "./styles.ts";

// A skill in the skills library (skills-page.tsx), as a piece of paper: one white card holding a
// sage pocket in a thin matte, and in it a miniature sheet of the skill's own instructions, legible
// and cropped by the pocket's foot, that glides up out of it under the pointer. Each earlier
// version is a 1px sheet's edge behind it, two at most, that fan up with it. A proposed skill is a
// draft at a glance: its pocket hatched mint, its sheet dashed tracing paper with hollow bullets
// and an empty stamp. Under the pocket only its title and a description of two lines: where it
// belongs is the section's to say, and everything else is the reader's (skill-doc-dialog.tsx).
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
  proposed,
}: {
  label: string;
  heading: string;
  miniature: SkillMiniature | undefined;
  /** What it shows while its instructions aren't read: when to use it. */
  fallback: string | null | undefined;
  proposed: boolean;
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
      {...stylex.props(styles.sheet, proposed && styles.tracing)}
    >
      {proposed ? <span {...stylex.props(styles.stamp)} /> : null}
      <div {...stylex.props(styles.sheetContent)}>
        <span {...stylex.props(styles.label)}>{label}</span>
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
                line.kind === "bullet" ? styles.bullet : styles.prose,
                line.kind === "bullet" && proposed && styles.hollowBullet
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

/** A skill in the library: its miniature sheet in its pocket, its title and when to use it. */
export const SkillCard = ({
  title,
  description,
  version,
  proposed = false,
  miniature,
  onOpen,
  actions,
}: {
  /** The skill's name as people read it: the card's title, and the button that opens it. */
  title: string;
  /** When Grasp uses it, in its writer's words: clamped to two lines. */
  description?: string | null;
  /** The version in use, which its stacked edges count; null while none is. */
  version: number | null;
  /** A skill proposed to the person: drawn as a draft. */
  proposed?: boolean;
  /** Its instructions' heading and first lines, once read; until then its description stands in. */
  miniature?: SkillMiniature | undefined;
  /** Opens the skill to read. */
  onOpen: () => void;
  /** The actions in the "…" menu. */
  actions: readonly SkillCardAction[];
}) => {
  const { t } = useLingui();
  const id = useId();
  const described =
    description !== undefined && description !== null && description !== "";
  const earlier = version === null ? 0 : Math.min(Math.max(version - 1, 0), 2);
  const inUse = version ?? 0;
  const label = proposed
    ? t({ message: "Draft · proposed", context: "a skill's miniature sheet" })
    : t({ message: `Skill · v${inUse}`, context: "a skill's miniature sheet" });
  return (
    <article
      {...stylex.props(
        styles.card,
        skillCardMarker,
        proposed && styles.proposedCard
      )}
    >
      <div {...stylex.props(styles.pocket, proposed && styles.proposedPocket)}>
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
          fallback={description}
          heading={title}
          label={label}
          miniature={miniature}
          proposed={proposed}
        />
      </div>
      <div {...stylex.props(styles.words)}>
        <div {...stylex.props(styles.titleRow)}>
          <h3 {...stylex.props(styles.heading)}>
            {/* A title cut short is whole in its tooltip. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-describedby={described ? `${id}-description` : undefined}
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
        {/* Always there, two lines high where cards stand side by side, so a row's titles line up. */}
        <p
          aria-hidden={described ? undefined : true}
          id={described ? `${id}-description` : undefined}
          title={described ? description : undefined}
          {...stylex.props(styles.description)}
        >
          {description}
        </p>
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
