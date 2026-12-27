import type { ConnectionScope } from "@grasp-os/shared/connections";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { brands, isBrand } from "./brands.ts";
import type { Integration } from "./integrations.ts";
import { logoGround } from "./logo-ground.ts";

// Who uses a connection an admin makes, as two cards side by side: just for
// them, or for the company. Each card draws who reaches the app as a small
// picture (one person, or a few, an arrow, the app's mark), then its name
// with a radio's circle, then two plain lines of what it means. Underneath
// is a native radio group, so Tab reaches the chosen card, the arrows move
// between the two, and a screen reader says which is chosen: the card is
// the radio's label, named by its title and described by its lines.

const HOVER = media.hover;

const styles = stylex.create({
  cards: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["3"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  card: {
    display: "grid",
    alignContent: "start",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    padding: space["4"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: {
      default: colors.muted,
      [HOVER]: { default: colors.muted, ":hover": colors.card },
    },
    boxShadow: {
      default: `inset 0 0 0 ${size.hairline} ${colors.border}`,
      [HOVER]: {
        default: `inset 0 0 0 ${size.hairline} ${colors.border}`,
        ":hover": `inset 0 0 0 ${size.hairline} ${colors.borderStrongColor}`,
      },
      ":has(:focus-visible)": `inset 0 0 0 1.5px ${colors.pine}, 0 0 0 3px color-mix(in oklch, ${colors.pine} 14%, transparent)`,
    },
    // In forced colours the shadow is dropped: a real border draws the edge.
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "CanvasText",
    color: colors.foreground,
    cursor: "pointer",
    transitionProperty: "background-color, box-shadow",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
    outline: "none",
  },
  // The chosen card: crisp single pine edge with a whisper-soft outer halo, never a double ring.
  chosen: {
    backgroundColor: colors.card,
    boxShadow: {
      default: `inset 0 0 0 1.5px ${colors.pine}, 0 0 0 3px color-mix(in oklch, ${colors.pine} 8%, transparent)`,
      ":has(:focus-visible)": `inset 0 0 0 1.5px ${colors.pine}, 0 0 0 3px color-mix(in oklch, ${colors.pine} 16%, transparent)`,
    },
    borderWidth: { default: 0, [media.forcedColors]: 3 },
  },
  // Who reaches the app, drawn on a borderless soft sage wash (no box-in-box).
  picture: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["3"],
    height: "56px",
    paddingInline: space["3"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklch, ${colors.pine} 5%, ${colors.muted})`,
  },
  people: { display: "flex", alignItems: "center" },
  person: {
    position: "relative",
    zIndex: 3,
    display: "grid",
    placeItems: "center",
    width: "26px",
    height: "26px",
    borderRadius: radius.circle,
    backgroundColor: colors.pine,
    color: colors.primaryForegroundOnColor,
    boxShadow: `0 0 0 2px ${colors.card}`,
    fontFamily: font.sans,
    fontSize: "11px",
    lineHeight: 1,
    fontWeight: font.weightMedium,
    forcedColorAdjust: "none",
  },
  // The people behind the first in a cluster: fanned cleanly behind so the initial is never clipped.
  next: { marginInlineStart: "-8px" },
  second: {
    zIndex: 2,
    backgroundColor: `color-mix(in oklch, ${colors.pine} 55%, ${colors.card})`,
  },
  third: {
    zIndex: 1,
    backgroundColor: `color-mix(in oklch, ${colors.pine} 28%, ${colors.card})`,
  },
  arrow: {
    display: "inline-flex",
    color: colors.mutedForeground,
    opacity: 0.65,
    [iconVars.size]: size.iconSm,
  },
  // The app's own mark inside one crisp circle matching the person's circle beside it (no nested square tile).
  app: {
    display: "grid",
    placeItems: "center",
    width: "26px",
    height: "26px",
    borderRadius: radius.circle,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    overflow: "hidden",
    flexShrink: 0,
  },
  appLogo: {
    width: "16px",
    height: "16px",
    objectFit: "contain",
  },
  head: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    gap: space["2"],
  },
  title: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // A radio's circle, drawn: the input under it is hidden, the card is its label.
  circle: {
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: "16px",
    height: "16px",
    borderRadius: radius.circle,
    boxShadow: `inset 0 0 0 1.5px ${colors.controlBorder}`,
    transitionProperty: "box-shadow",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  circleOn: { boxShadow: `inset 0 0 0 1.5px ${colors.pine}` },
  dot: {
    width: "8px",
    height: "8px",
    borderRadius: radius.circle,
    backgroundColor: {
      default: colors.pine,
      [media.forcedColors]: "CanvasText",
    },
  },
  summary: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
});

/** The person's initial, for the picture: the first letter of their name, as a reader sees it. */
const initialOf = (name: string): string => {
  const [first] = new Intl.Segmenter().segment(name.trim());
  return (first?.segment ?? "").toLocaleUpperCase();
};

/** The connector's bare mark inside the 26px circle badge (never a square tile inside a circle). */
const CircleMark = ({
  integration,
}: {
  integration: Pick<Integration, "id" | "logo" | "name">;
}) => {
  const [missing, setMissing] = useState(false);
  if (integration.logo !== null && !missing) {
    return (
      <img
        alt=""
        decoding="async"
        onError={() => {
          setMissing(true);
        }}
        src={integration.logo}
        {...stylex.props(styles.appLogo)}
      />
    );
  }
  return (
    <BrandIcon
      decorative
      {...(isBrand(integration.id)
        ? { logo: brands[integration.id].logo }
        : {})}
      name={integration.name}
      size="xs"
      tile={false}
    />
  );
};

/** One card: its picture, its name and circle, and one calm sentence. */
const ScopeCard = ({
  value,
  chosen,
  name,
  title,
  summary,
  people,
  initial,
  integration,
  onScope,
}: {
  value: ConnectionScope;
  chosen: boolean;
  /** The radio group's name. */
  name: string;
  title: string;
  summary: string;
  /** How many people the picture shows reaching the app. */
  people: 1 | 3;
  /** The person's initial, on the first of them. */
  initial: string;
  integration: Pick<Integration, "id" | "logo" | "name">;
  onScope: (scope: ConnectionScope) => void;
}) => {
  const id = useId();
  return (
    <label
      data-chosen={chosen || undefined}
      {...stylex.props(styles.card, chosen && styles.chosen)}
    >
      <input
        aria-describedby={`${id}-summary`}
        aria-labelledby={`${id}-title`}
        checked={chosen}
        name={name}
        onChange={() => {
          onScope(value);
        }}
        type="radio"
        value={value}
        {...stylex.props(visuallyHidden)}
      />
      <span aria-hidden="true" {...stylex.props(styles.picture)}>
        <span {...stylex.props(styles.people)}>
          <span {...stylex.props(styles.person)}>{initial}</span>
          {people === 3 ? (
            <>
              <span
                {...stylex.props(styles.person, styles.next, styles.second)}
              />
              <span
                {...stylex.props(styles.person, styles.next, styles.third)}
              />
            </>
          ) : null}
        </span>
        <span {...stylex.props(styles.arrow)}>
          <Icon icon={ArrowRightIcon} />
        </span>
        <span
          {...stylex.props(
            styles.app,
            integration.logo !== null && logoGround.tile
          )}
        >
          <CircleMark integration={integration} />
        </span>
      </span>
      <span {...stylex.props(styles.head)}>
        <span id={`${id}-title`} {...stylex.props(styles.title)}>
          {title}
        </span>
        <span
          aria-hidden="true"
          {...stylex.props(styles.circle, chosen && styles.circleOn)}
        >
          {chosen ? <span {...stylex.props(styles.dot)} /> : null}
        </span>
      </span>
      <p id={`${id}-summary`} {...stylex.props(styles.summary)}>
        {summary}
      </p>
    </label>
  );
};

/**
 * An admin's choice of who uses the connection they make: just them, or
 * the company, as two cards to press. For an app they sign in to
 * (`auth` "managed"), the company's card says that whatever is done
 * through it is done as their account there; an app connected with a key
 * may hold one that is no person's.
 */
export const ScopeCards = ({
  scope,
  onScope,
  integration,
  person,
}: {
  scope: ConnectionScope;
  onScope: (scope: ConnectionScope) => void;
  integration: Pick<Integration, "id" | "logo" | "name" | "auth">;
  /** The admin's name (else their address), whose initial the pictures show. */
  person: string;
}) => {
  const { t } = useLingui();
  const name = useId();
  const initial = initialOf(person);
  const app = integration.name;
  return (
    <fieldset
      aria-label={t`Who uses it`}
      role="radiogroup"
      {...stylex.props(styles.cards)}
    >
      <ScopeCard
        chosen={scope === "personal"}
        initial={initial}
        integration={integration}
        name={name}
        onScope={onScope}
        people={1}
        summary={t`Only your own chats can use it. Your data stays private to you.`}
        title={t`Just for you`}
        value="personal"
      />
      <ScopeCard
        chosen={scope === "shared"}
        initial={initial}
        integration={integration}
        name={name}
        onScope={onScope}
        people={3}
        summary={
          integration.auth === "managed"
            ? t({
                message: `Shared in chats, Apps and workflows. You pick the teams and tools next. Everything done through it is done as your account at ${app}.`,
                comment:
                  "{app} is the name of the app being connected. The admin signs in with their own account there, and the company's use of the connection acts as that account.",
              })
            : t`Shared in chats, Apps and workflows. You pick the teams and tools next.`
        }
        title={t`For the company`}
        value="shared"
      />
    </fieldset>
  );
};
