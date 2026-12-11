import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { DitherCardHover, ditherHover } from "../../make/dither-card-hover.tsx";
import { cardMarker } from "./app-card.stylex.ts";
import { AppCardGround } from "./ground.tsx";
import type { AppCardGroundFinish, AppCardGroundTone } from "./ground.tsx";
import { styles } from "./styles.ts";

// An App on the Apps page (apps-overview.tsx), an editorial gallery print: one bordered card, its
// top a tall stage on a drawn ground of the App's own, where the App's window peeks in from the
// start and runs off the end, so it reads as a look into a living App; a hairline; and under it a
// plate with the App's serif title (the link that opens it), a description of two lines at most,
// and a foot with where it stands, as a pill, and the process it serves. A "…" at the title's end
// opens the card's own actions. The window shows the picture core keeps of the
// App's current version (app-pictures.ts), read from where core serves it to those who may open
// the App; with none, or one that won't load, it shows the App's mark and that there is no picture
// yet. A running App per card was a whole second Grasp, so a picture stands in for it.
//
// The card is one press (the title's link reaches over it) and one tab stop, with the "…" a
// second; the link's focus rings the card.

/** One action in the card's "…" menu. */
export type AppCardAction = DropdownMenuMoreItem;

/** The words a heading of the card is written in, under the page's own heading. */
const Heading = ({ children }: { children: ReactNode }) => (
  <h3 {...stylex.props(styles.heading)}>{children}</h3>
);

/**
 * The window on the stage: the App's picture, or its mark over a quiet line while none is kept or
 * the one kept won't load (gone, or no longer the person's to see).
 */
const AppWindow = ({
  mark,
  picture,
}: {
  mark: ReactNode;
  picture: string | null;
}) => {
  const { t } = useLingui();
  const [failed, setFailed] = useState<string>();
  return (
    <div {...stylex.props(styles.window)}>
      {picture !== null && picture !== failed ? (
        <img
          alt=""
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => {
            setFailed(picture);
          }}
          src={picture}
          {...stylex.props(styles.picture)}
        />
      ) : (
        <div {...stylex.props(styles.quiet)}>
          <span aria-hidden="true" {...stylex.props(styles.quietMark)}>
            {mark}
          </span>
          <p {...stylex.props(styles.quietWords)}>{t`No preview yet`}</p>
        </div>
      )}
    </div>
  );
};

/** An App on the Apps page: its stage and window, its title, what it is for and where it stands. */
export const AppCard = ({
  app,
  title,
  mark,
  description,
  status,
  meta,
  picture,
  tone,
  finish,
  actions,
}: {
  /** The App's ID: the card opens it (/apps/$app). */
  app: string;
  /** The App's name: the card's title, and the link that opens it. */
  title: string;
  /** The App's mark, in its window while it has no picture. Decorative: the title names the App. */
  mark: ReactNode;
  /** What it is for, in its builder's words. Clamped to one line. */
  description?: string;
  /** Where it stands: a Badge at the plate's foot. */
  status: ReactNode;
  /** Beside the status, in one line: the business process it serves; left out, nothing. */
  meta?: string;
  /** Where its current version's picture is read (`AppOverview.picture`); null while it has none. */
  picture: string | null;
  /** The calm editorial wash and subtle finish behind the window (`appCardGroundOf`). */
  tone: AppCardGroundTone;
  finish: AppCardGroundFinish;
  /** The actions in the "…" menu. */
  actions: readonly AppCardAction[];
}) => {
  const { t } = useLingui();
  const id = useId();
  const described = description !== undefined && description !== "";
  const describedBy = described
    ? `${id}-description ${id}-status`
    : `${id}-status`;
  return (
    <article {...stylex.props(styles.card, cardMarker)}>
      <div {...stylex.props(styles.stage)}>
        <AppCardGround finish={finish} tone={tone} />
        <AppWindow mark={mark} picture={picture} />
      </div>
      <div {...stylex.props(styles.plate)}>
        <div {...stylex.props(styles.titleRow)}>
          <Heading>
            <Link
              aria-describedby={describedBy}
              data-card-link=""
              params={{ app }}
              title={title}
              to="/apps/$app"
              {...stylex.props(styles.link)}
            >
              {title}
            </Link>
          </Heading>
          <span {...stylex.props(styles.more)}>
            <DropdownMenuMore aria-label={t`More, ${title}`} items={actions} />
          </span>
        </div>
        {/* Always there, two lines high, so a card without a description keeps its row's lines. */}
        <p
          aria-hidden={described ? undefined : true}
          id={described ? `${id}-description` : undefined}
          title={described ? description : undefined}
          {...stylex.props(styles.description)}
        >
          {description}
        </p>
        <div {...stylex.props(styles.meta)}>
          <span id={`${id}-status`}>{status}</span>
          {meta === undefined ? null : (
            <span title={meta} {...stylex.props(styles.metaWords)}>
              {meta}
            </span>
          )}
        </div>
      </div>
    </article>
  );
};

/**
 * New app as the grid's first card: a dashed card on the muted surface with a plus, the brand's
 * dither washing in from its edge under the pointer, leading to a chat that makes one (the normal
 * chat page, `/?make=app`). The host passes its words.
 */
export const NewAppCard = ({
  title,
  line,
}: {
  /** Its name: "New app". */
  title: string;
  /** One calm line under it. */
  line: string;
}) => (
  <Link
    data-slot="app-card-new"
    search={{ make: "app" }}
    to="/"
    {...stylex.props(styles.make, ditherHover.host, focusRing)}
  >
    <DitherCardHover />
    <span
      aria-hidden="true"
      data-dither-clear=""
      {...stylex.props(styles.makeBadge, ditherHover.above)}
    >
      <Icon icon={PlusIcon} />
    </span>
    <span
      data-dither-clear=""
      {...stylex.props(styles.makeWords, ditherHover.above)}
    >
      <span {...stylex.props(styles.makeTitle)}>{title}</span>
      <span {...stylex.props(styles.makeLine)}>{line}</span>
    </span>
  </Link>
);

/**
 * The Apps page's grid: one to three cards a row, by the room it has, after `lead` (New app) when
 * given; `empty` across the row where it has no cards.
 */
export const AppCardGrid = ({
  children,
  empty,
  lead,
}: {
  children: ReactNode[];
  empty: ReactNode;
  lead?: ReactNode;
}) => (
  <div {...stylex.props(styles.room)}>
    <div {...stylex.props(styles.grid)}>
      {lead}
      {children.length === 0 ? (
        <div {...stylex.props(styles.empty)}>{empty}</div>
      ) : (
        children
      )}
    </div>
  </div>
);
