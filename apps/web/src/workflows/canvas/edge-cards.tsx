import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import {
  CableIcon,
  CalendarIcon,
  CheckIcon,
  Icon,
  LinkIcon,
  MailIcon,
  PlayIcon,
  SettingsIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart } from "@ui-sdk/react/primitive";
import { useId } from "react";
import type { ComponentProps, ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import { END_ID } from "./canvas-layout.ts";
import type { Box, CanvasLayout } from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import { CardWords, NotSaved } from "./step-card.tsx";
import { Mark } from "./step-mark.tsx";
import type { TestPath } from "./test-path.ts";

// The first card, what starts the workflow, and the last, its End.

/** What starts it, as its stage says: by its first trigger's kind. */
interface StartWords {
  title: string;
  hint?: string;
  icon: IconData;
}

/** What starts it, as its stage says: by its first trigger's kind. */
export const useStartWords = (): ((
  trigger: TriggerKind | null | undefined
) => StartWords) => {
  const { t } = useLingui();
  return (trigger) => {
    if (trigger === undefined) {
      // Not known to this reader: core tells only those who manage it.
      return {
        title: t({ message: "Starts", context: "where a workflow starts" }),
        icon: PlayIcon,
      };
    }
    if (trigger === null) {
      return {
        title: t`By hand or from a chat`,
        hint: t`Someone starts it, here or by asking Grasp.`,
        icon: PlayIcon,
      };
    }
    const kinds: Record<TriggerKind, StartWords> = {
      schedule: {
        title: t`On a schedule`,
        hint: t`Starts the workflow at set times, in your time zone.`,
        icon: CalendarIcon,
      },
      email: {
        title: t`When an email arrives`,
        hint: t`Mail sent to the workflow's own address starts it.`,
        icon: MailIcon,
      },
      connector: {
        title: t`From a connected app`,
        hint: t`Starts when something happens in a connected account, such as a new email or file.`,
        icon: CableIcon,
      },
      webhook: {
        title: t`From a webhook`,
        hint: t`Another system calls an address an admin made.`,
        icon: LinkIcon,
      },
    };
    return kinds[trigger];
  };
};

/** What starts it on one line: the first thing that does and how many more do, or that none of it can. */
export const useStartLine = (): ((
  first: string,
  more?: number,
  blocked?: boolean
) => string) => {
  const { t } = useLingui();
  return (first, more = 0, blocked = false) => {
    if (blocked) {
      return t`${first} · Not active yet`;
    }
    return more === 0
      ? first
      : t`${plural(more, { one: `${first} · # more`, other: `${first} · # more` })}`;
  };
};

/** A card that is one of the canvas's buttons beside its steps: `id`'s. */
const PressableEdge = ({
  id,
  label,
  described,
  look,
  children,
}: {
  id: string;
  label?: string;
  described?: string | undefined;
  look: ReturnType<typeof stylex.props>;
  children: ReactNode;
}) =>
  usePart(
    canvasBehaviour,
    "step",
    { value: id },
    { "aria-label": label, "aria-describedby": described, ...look, children },
    "button"
  );

/** What starts it, or its End: a card as a step's, pressed to open it where its reader may (`pressable`). */
export const EdgeCard = ({
  id,
  box,
  label,
  chosen,
  pressable,
  reached = false,
  unsaved,
  ...words
}: {
  id: string;
  box: Box;
  /** Whether a test's run came to it. */
  reached?: boolean;
  /** What it is called, where its words alone don't say. */
  label?: string;
  chosen: boolean;
  pressable: boolean;
  unsaved: readonly string[] | undefined;
} & Pick<ComponentProps<typeof CardWords>, "line" | "mark" | "title">) => {
  const said = useId();
  const look = stylex.props(
    styles.placed,
    styles.card,
    pressable && styles.cardPressable,
    reached && styles.cardReached,
    chosen && styles.cardChosen,
    place.at(box.x, box.y),
    place.size(box.width, box.height)
  );
  const isUnsaved = unsaved?.includes(id) === true;
  const card = isUnsaved ? (
    <CardWords {...words} line={<NotSaved id={said} />} />
  ) : (
    <CardWords {...words} />
  );
  return pressable ? (
    <PressableEdge
      // Its label leaves its words out.
      described={isUnsaved ? said : undefined}
      id={id}
      label={label}
      look={look}
    >
      {card}
    </PressableEdge>
  ) : (
    <div {...look}>{card}</div>
  );
};

/** Whether a test's run is proven to have come to the End. */
const endReached = (
  { lines }: CanvasLayout,
  path: TestPath | undefined
): boolean =>
  path?.finished === true &&
  lines.some(({ id, to }) => to === END_ID && path.lines.has(id));

/**
 * The End. One no way comes to is no place in the flow, only what the workflow
 * gives back: named so, and there only for who may set it.
 */
export const EndCard = ({
  layout,
  ending,
  path,
  ...card
}: {
  layout: CanvasLayout;
  ending: string | undefined;
  path: TestPath | undefined;
} & Pick<
  ComponentProps<typeof EdgeCard>,
  "chosen" | "pressable" | "unsaved"
>) => {
  const { t } = useLingui();
  const said = useId();
  const { apart: isApart, ...box } = layout.end;
  const line = ending ?? t`Workflow finishes`;
  if (!isApart) {
    return (
      <EdgeCard
        {...card}
        box={box}
        id={END_ID}
        line={line}
        mark={<Mark icon={CheckIcon} tone="end" />}
        reached={endReached(layout, path)}
        title={t({
          message: "End",
          context: "where a workflow's run ends",
        })}
      />
    );
  }
  return card.pressable ? (
    <PressableEdge
      described={said}
      id={END_ID}
      label={t`What it gives back`}
      look={stylex.props(
        styles.placed,
        styles.card,
        styles.gives,
        card.chosen && styles.cardChosen,
        place.at(box.x, box.y),
        place.size(box.width, box.height)
      )}
    >
      {card.unsaved?.includes(END_ID) === true ? (
        <NotSaved />
      ) : (
        <>
          <Icon icon={SettingsIcon} />
          <span {...stylex.props(styles.cutName)}>{t`What it gives back`}</span>
        </>
      )}
      <span id={said} {...stylex.props(visuallyHidden)}>
        {line}
      </span>
    </PressableEdge>
  ) : null;
};
