import type {
  BrainEntityRef,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { Badge } from "@grasp-os/ui/components/badge";
import { Icon, LockIcon, TriangleAlertIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { CardBackdrop } from "../../frame/card-backdrop.tsx";
import { memoriesSearch } from "../memories-view.ts";
import type { MemoriesPill } from "../memories-view.ts";
import {
  EntityName,
  entityIcon,
  memoryCount,
  MetaLine,
  useKindName,
  useOnlyYou,
} from "../memory-words.tsx";
import { memoryCardMarker } from "./memory-card.stylex.ts";
import { miniatureLinesOf } from "./miniature-lines.ts";
import { styles } from "./styles.ts";

// A thing the Brain remembers on the memories shelf (memories-page.tsx), as a piece of paper, the
// skill card's craft: one white card holding a pocket in a thin matte, its ground a calm green
// chosen from the entity (CardBackdrop), warm where sources disagree; in it a miniature dossier of
// what it holds, cropped by the pocket's foot, that glides up out of it under the pointer, with a
// sheet's edge behind it for a second memory and another for a third. Under the pocket its name,
// what it holds in two lines, and a quiet line of whose it is and how many memories.
//
// The card is one press and one tab stop: its name's link reaches over it, and its focus rings the
// card. The miniature only pictures what the words under it say, so a screen reader skips it.

/** An entity's key, for React and for its ground. */
export const keyOf = ({ store, id }: BrainEntityRef): string =>
  `${store}:${id}`;

/** The miniature dossier in the pocket: whose or what kind, its name, and what it holds. */
const Dossier = ({
  entity,
  label,
}: {
  entity: BrainShelfEntity;
  label: string;
}) => {
  const lines = miniatureLinesOf(entity.preview);
  return (
    <div aria-hidden="true" {...stylex.props(styles.sheet)}>
      <div {...stylex.props(styles.sheetContent)}>
        <span {...stylex.props(styles.label)}>
          <span {...stylex.props(styles.labelWords)}>
            <span>{label}</span>
            <span>·</span>
            <span>
              {entity.count}
              {entity.more ? "+" : ""}
            </span>
          </span>
          <Icon icon={entityIcon(entity.entity, entity.kind)} />
        </span>
        <span {...stylex.props(styles.miniHeading)}>
          <EntityName entity={entity} you={entity.you} />
        </span>
        <span {...stylex.props(styles.rule)} />
        {lines.length === 0 ? (
          <>
            <span {...stylex.props(styles.blank)} />
            <span {...stylex.props(styles.blank, styles.blankShort)} />
          </>
        ) : (
          <ul {...stylex.props(styles.lines)}>
            {lines.map((line, index) => (
              <li
                // The lines are the preview's own, in order; two may say the same.
                key={index}
                {...stylex.props(
                  styles.line,
                  entity.contested && styles.warmLine
                )}
              >
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

/** One entity's card on the shelf: its dossier in its pocket, its name, what it holds and its count. */
export const MemoryCard = ({
  entity,
  pill = "all",
}: {
  entity: BrainShelfEntity;
  /** The shelf's pill chosen, which the address keeps as the card opens. */
  pill?: MemoriesPill;
}) => {
  const { t } = useLingui();
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  const own = entity.entity.store === "own";
  const whose = own ? onlyYou : kindName(entity.kind);
  const summary = entity.preview.join(" ");
  const stacked = Math.min(Math.max(entity.count - 1, 0), 2);
  return (
    <li
      {...stylex.props(
        memoryCardMarker,
        styles.card,
        entity.contested && styles.contestedCard
      )}
    >
      <div aria-hidden="true" {...stylex.props(styles.pocket)}>
        <CardBackdrop
          seed={keyOf(entity.entity)}
          tone={entity.contested ? "draft" : "evergreen"}
        />
        {stacked >= 2 ? (
          <span {...stylex.props(styles.edge, styles.edgeFar)} />
        ) : null}
        {stacked >= 1 ? (
          <span {...stylex.props(styles.edge, styles.edgeNear)} />
        ) : null}
        <Dossier entity={entity} label={whose} />
      </div>
      <div {...stylex.props(styles.words)}>
        <div {...stylex.props(styles.titleRow)}>
          <h2 {...stylex.props(styles.heading)}>
            <Link
              search={memoriesSearch({ pill, open: entity.entity })}
              to="/brain/memories"
              {...stylex.props(styles.open)}
            >
              <EntityName entity={entity} you={entity.you} />
            </Link>
          </h2>
          {own ? (
            <span {...stylex.props(styles.lock)}>
              <Icon icon={LockIcon} />
            </span>
          ) : null}
          {entity.contested ? (
            <>
              <span aria-hidden="true" {...stylex.props(styles.mark)}>
                <Badge icon={TriangleAlertIcon} size="sm" variant="warning">
                  {t({
                    message: "Disagreement",
                    context: "sources disagree on something, on a card",
                  })}
                </Badge>
              </span>
              <span {...stylex.props(visuallyHidden)}>
                {t`Sources disagree on something here`}
              </span>
            </>
          ) : null}
        </div>
        {/* Always there, two lines high where cards stand side by side, so a row's lines align. */}
        <p
          aria-hidden={summary === "" ? true : undefined}
          title={summary === "" ? undefined : summary}
          {...stylex.props(styles.summary)}
        >
          {summary}
        </p>
        <span {...stylex.props(styles.meta)}>
          <MetaLine facts={[whose, memoryCount(entity.count, entity.more)]} />
        </span>
      </div>
    </li>
  );
};

/** The shelf's grid: one to four cards a row, by the room it has. */
export const MemoryCardGrid = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.room)}>
    <ul {...stylex.props(styles.grid)}>{children}</ul>
  </div>
);
