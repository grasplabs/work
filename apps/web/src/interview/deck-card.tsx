import { cardLimits } from "@grasp-os/shared/interview-cards";
import { ChevronUpIcon, Icon, PencilIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

import { hasWords, lightWide, longName, TITLE_LINE } from "./deck-lay.ts";
import type { Setting, Spot } from "./deck-lay.ts";
import { leaveCardOut, titleCard } from "./deck.ts";
import type { DeckCard } from "./deck.ts";
import { face } from "./face.stylex.ts";
import { lights } from "./stage/feels.ts";
import { fits } from "./talk.stylex.ts";

// One card of the deck (cards.tsx): what they said about one thing, in
// their own sentences on the light Stephen gives at it, and its name in
// plain words under it. While it is before them they can put its name
// right, leave the card out, and see everything they said about it.

const settle = "cubic-bezier(0.2, 0.8, 0.2, 1)";

const styles = stylex.create({
  card: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    overflow: "clip",
    padding: { default: "10px", [fits.narrow]: "8px" },
    borderRadius: { default: "36px", [fits.narrow]: "32px" },
    backgroundColor: "#fff",
    color: face.ink,
    fontFamily: font.sans,
    pointerEvents: "auto",
    transitionProperty: {
      default:
        "transform, width, height, opacity, filter, box-shadow, background-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: "950ms, 800ms, 800ms, 450ms, 500ms, 500ms, 500ms",
    transitionTimingFunction: `cubic-bezier(0.25, 1.25, 0.4, 1), ${settle}, ${settle}, ease, ease, ease, ease`,
  },
  at: (transform: string, width: number, height: number, front: number) => ({
    transform,
    width,
    height,
    zIndex: front,
  }),
  shade: (deep: string) => ({
    boxShadow: `0 44px 80px -36px ${deep}, 0 4px 14px -8px rgb(30 20 90 / 0.4)`,
  }),
  waits: { opacity: 0, filter: "blur(14px)" },
  out: {
    opacity: 0,
    transitionDuration: "700ms, 800ms, 800ms, 500ms, 500ms, 500ms, 500ms",
    transitionTimingFunction: "cubic-bezier(0.6, 0, 0.8, 0.4)",
  },
  // The one that annoys them most stands out; the others step back.
  mine: (full: string, deep: string) => ({
    boxShadow: `0 0 0 5px ${full}, 0 50px 90px -34px ${deep}`,
  }),
  dim: { backgroundColor: "#eceef8", color: "rgb(23 22 74 / 0.72)" },
  dimField: { filter: "saturate(0.45) brightness(1.02)" },
  field: {
    position: "relative",
    display: "flex",
    alignItems: "flex-end",
    flexGrow: 1,
    minHeight: 0,
    padding: "12px",
    borderRadius: { default: "26px", [fits.narrow]: "24px" },
    overflow: "clip",
    transitionProperty: "filter",
    transitionDuration: "500ms",
  },
  ground: (bright: string, full: string, deep: string) => ({
    backgroundImage: `linear-gradient(160deg, ${bright}, ${full} 60%, ${deep})`,
  }),
  light: {
    position: "absolute",
    inset: "-30%",
    animationName: {
      default: stylex.keyframes({
        from: { transform: "translate(-5%, -3%) rotate(-5deg)" },
        to: { transform: "translate(6%, 3%) rotate(6deg) scale(1.08)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "11s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
  },
  shine: (
    light: string,
    bright: string,
    full: string,
    deep: string,
    beside: string
  ) => ({
    backgroundImage: `radial-gradient(38% 34% at 30% 26%, ${light}, transparent), radial-gradient(44% 40% at 74% 30%, ${beside}, transparent), radial-gradient(60% 46% at 46% 44%, ${bright}, transparent), linear-gradient(transparent 34%, ${full} 46%, ${deep} 64%)`,
  }),
  said: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "7px",
    maxWidth: "100%",
    maxHeight: "100%",
    margin: 0,
    padding: 0,
    listStyleType: "none",
    overflowY: "auto",
    scrollbarWidth: "none",
  },
  bubble: {
    flexShrink: 0,
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingInline: "16px",
    paddingBlock: "10px 11px",
    borderRadius: "16px",
    backgroundColor: "#fff",
    color: face.ink,
    fontSize: "0.97rem",
    lineHeight: 1.35,
    textWrap: "pretty",
    overflowWrap: "anywhere",
  },
  // Clear of the button in the corner.
  first: { maxWidth: "calc(100% - 46px)" },
  // One long sentence never grows out of the card. Inside its bubble: the
  // line after the last would show in the bubble's own padding.
  short: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: { default: 4, [fits.low]: 1 },
    overflow: "hidden",
  },
  shortTo: (lines: number) => ({ WebkitLineClamp: lines }),
  name: {
    position: "relative",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    boxSizing: "border-box",
    minHeight: { default: "92px", [fits.low]: "68px" },
    paddingBlock: "10px 8px",
    paddingInline: "12px",
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontFamily: font.serif,
    fontSize: { default: "1.75rem", [fits.narrow]: "1.625rem" },
    fontWeight: 400,
    lineHeight: 1.1,
    letterSpacing: "-0.02em",
    textWrap: "balance",
    overflowWrap: "anywhere",
  },
  longer: { fontSize: "1.375rem" },
  // They are putting it right.
  written: {
    borderRadius: "14px",
    outlineWidth: "2px",
    outlineStyle: "solid",
    outlineColor: face.mark,
    outlineOffset: "5px",
    // Room between the ring and the words, which stay where they stood.
    marginInline: "-6px",
    paddingInline: "6px",
  },
  field2: {
    display: "block",
    width: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    letterSpacing: "inherit",
    resize: "none",
    outline: "none",
    fieldSizing: "content",
    caretColor: face.mark,
  },
  tool: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: "38px",
    height: "38px",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "99px",
    color: face.ink,
    backgroundColor: { default: "#eeeefb", ":hover": "#dfe0f8" },
    fontFamily: font.sans,
    fontSize: "0.9rem",
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "250ms",
  },
  corner: {
    position: "absolute",
    insetBlockStart: { default: "22px", [fits.narrow]: "20px" },
    insetInlineEnd: { default: "22px", [fits.narrow]: "20px" },
    backgroundColor: { default: "rgb(255 255 255 / 0.9)", ":hover": "#fff" },
  },
  times: {
    position: "absolute",
    insetBlockStart: { default: "22px", [fits.narrow]: "20px" },
    insetInlineStart: { default: "22px", [fits.narrow]: "20px" },
    width: "auto",
    paddingInline: "15px",
    backgroundColor: { default: "rgb(255 255 255 / 0.9)", ":hover": "#fff" },
  },
  // At the end the whole card is what they press.
  whole: {
    position: "absolute",
    inset: 0,
    zIndex: 2,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "inherit",
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  lyingName: (high: number) => ({
    minWidth: 0,
    minHeight: high,
    paddingInline: "12px",
  }),
  lying: { padding: "8px", borderRadius: "32px" },
  lyingField: { padding: "12px", borderRadius: "24px" },
  // As large as fits (deck-lay.ts); a name longer than its room ends in dots.
  lyingTitle: (size: string, lines: number) => ({
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: lines,
    overflow: "hidden",
    fontSize: size,
    lineHeight: TITLE_LINE,
    // The tail of a "y" reaches under its line.
    paddingBlockEnd: "0.11em",
    marginBlockEnd: "-0.11em",
  }),
  // Its light at the start, its name beside it.
  flat: { flexDirection: "row", padding: "8px", borderRadius: "28px" },
  flatField: {
    flexGrow: 0,
    flexShrink: 0,
    padding: 0,
    borderRadius: "20px",
  },
  flatLight: (width: number) => ({ width }),
  flatName: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 0,
    paddingBlock: 0,
    paddingInline: "16px 10px",
  },
  unseen: { display: "none" },
});

/** Its name; put right where it stands. */
const Title = ({
  id,
  title,
  open,
  setting,
  flat,
  draft,
  onDraft,
  onCommit,
  fieldRef,
  leaveRef,
}: {
  id: string;
  title: string;
  /** It is the card before them: the pencil is there. */
  open: boolean;
  /** How it is set once all of them lie there. */
  setting: Setting | null;
  flat: boolean;
  draft: string | null;
  onDraft: (next: string | null) => void;
  onCommit: () => void;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  leaveRef: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useLingui();
  const pencil = useRef<HTMLButtonElement>(null);
  // Done by a key: the pencil has the keyboard again once it is back.
  const byKey = useRef(false);
  useEffect(() => {
    if (draft === null && byKey.current) {
      byKey.current = false;
      pencil.current?.focus();
    }
  }, [draft]);
  const keys = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      byKey.current = true;
      onCommit();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      byKey.current = true;
      onDraft(null);
    }
  };
  return (
    <div
      {...stylex.props(
        styles.name,
        setting !== null && styles.lyingName(setting.named),
        flat && styles.flatName
      )}
    >
      <h2
        id={id}
        {...stylex.props(
          styles.title,
          title.length > longName && styles.longer,
          setting !== null &&
            styles.lyingTitle(`${setting.size / 16}rem`, setting.lines),
          draft !== null && styles.written
        )}
      >
        {draft === null ? (
          title
        ) : (
          <textarea
            aria-label={t`Name of this card`}
            maxLength={cardLimits.title}
            onBlur={(event) => {
              // Moving focus to "Leave out" lets that click discard the edit instead of committing it first.
              if (event.relatedTarget !== leaveRef.current) {
                onCommit();
              }
            }}
            onChange={(event) => {
              onDraft(event.target.value);
            }}
            onKeyDown={keys}
            ref={(field) => {
              fieldRef.current = field;
              if (field !== null && document.activeElement !== field) {
                field.focus();
                field.setSelectionRange(field.value.length, field.value.length);
              }
            }}
            rows={1}
            value={draft}
            {...stylex.props(styles.field2)}
          />
        )}
      </h2>
      {open && draft === null ? (
        <button
          aria-label={t`Change the name`}
          onClick={() => {
            onDraft(title);
          }}
          ref={pencil}
          title={t`Change the name`}
          type="button"
          {...stylex.props(styles.tool, focusRing)}
        >
          <Icon icon={PencilIcon} />
        </button>
      ) : null}
    </div>
  );
};

/** What they said about it, on its light: the sentence that says most, or all of them. */
const Field = ({
  card: { feels, said },
  opened,
  setting,
  light: lit,
  wordless,
  dim,
}: {
  card: DeckCard;
  opened: boolean;
  /** How it is set once all of them lie there. */
  setting: Setting | null;
  /** How wide its light is at the start of a card that lies flat. */
  light: number | null;
  /** No room for a sentence under what stands in its corners. */
  wordless: boolean;
  dim: boolean;
}) => {
  const { t } = useLingui();
  const [light, bright, full, deep, beside] = lights[feels];
  return (
    <div
      {...stylex.props(
        styles.field,
        styles.ground(bright, full, deep),
        setting !== null && styles.lyingField,
        lit !== null && styles.flatField,
        lit !== null && styles.flatLight(lit),
        dim && styles.dimField
      )}
    >
      <span
        aria-hidden="true"
        {...stylex.props(
          styles.light,
          styles.shine(light, bright, full, deep, beside)
        )}
      />
      <ul
        aria-label={t`What you said about it`}
        {...stylex.props(
          styles.said,
          (lit !== null || wordless) && styles.unseen
        )}
      >
        {(opened ? said : said.slice(0, 1)).map((sentence, at) => (
          <li
            key={sentence}
            {...stylex.props(styles.bubble, opened && at === 0 && styles.first)}
          >
            <span
              {...stylex.props(
                !opened && styles.short,
                setting !== null && styles.shortTo(setting.saidLines)
              )}
            >
              {sentence}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** In the corners of the card before them: how often it came up, and the way to fold it or leave it out. */
const Corners = ({
  times,
  opened,
  onOpen,
  onLeaveOut,
  onBlurLeave,
  leaveRef,
}: {
  times: number;
  opened: boolean;
  onOpen: (open: boolean) => void;
  onLeaveOut: () => void;
  onBlurLeave: (related: EventTarget | null) => void;
  leaveRef: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useLingui();
  // A press meant to fold it back never leaves it out.
  const foldedAt = useRef(0);
  const says = opened ? t`Show less` : t`Leave out`;
  return (
    <>
      {times > 1 && !opened ? (
        <button
          onClick={() => {
            onOpen(true);
          }}
          type="button"
          {...stylex.props(styles.tool, styles.times, focusRing)}
        >
          <Plural one="Came up # time" other="Came up # times" value={times} />
        </button>
      ) : null}
      <button
        aria-label={says}
        onBlur={(event) => {
          if (!opened) {
            onBlurLeave(event.relatedTarget);
          }
        }}
        onClick={(event) => {
          if (opened) {
            foldedAt.current = event.timeStamp;
            onOpen(false);
          } else if (event.timeStamp - foldedAt.current > 450) {
            onLeaveOut();
          }
        }}
        onMouseDown={(event) => {
          // Keep the title field from blurring and committing before Leave out discards it.
          if (!opened) {
            event.preventDefault();
          }
        }}
        ref={opened ? undefined : leaveRef}
        title={says}
        type="button"
        {...stylex.props(styles.tool, styles.corner, focusRing)}
      >
        <Icon icon={opened ? ChevronUpIcon : XIcon} />
      </button>
    </>
  );
};

/** What lies on a card, and how: before them, set aside, or one of all of them to choose from. */
export const Card = ({
  card,
  spot,
  middle,
  all,
  flat: flatly,
  setting: set,
  mine,
  opened,
  onOpen,
  onPick,
  onLook,
}: {
  card: DeckCard;
  spot: Spot;
  /** The middle of the room, across. */
  middle: number;
  /** They choose between all of them. */
  all: boolean;
  /** Then it lies flat, its name beside its light. */
  flat: boolean;
  /** How the words on them are set then. */
  setting: Setting;
  /** They chose this one, or another; null until they do. */
  mine: boolean | null;
  /** Everything that was said about it stands on it. */
  opened: boolean;
  onOpen: (open: boolean) => void;
  onPick: () => void;
  onLook: (on: boolean) => void;
}) => {
  const id = useId();
  const { place, said, title, feels } = card;
  const { 2: full, 3: deep } = lights[feels];
  const now = place === "now";
  const lying = all && place === "kept";
  const flat = lying && flatly;
  const setting = lying ? set : null;
  const [draft, setDraft] = useState<string | null>(null);
  const editing = now ? draft : null;
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const leaveRef = useRef<HTMLButtonElement>(null);
  const article = useRef<HTMLElement>(null);
  const commitDraft = (): void => {
    if (editing !== null) {
      titleCard(editing);
      setDraft(null);
    }
  };
  // What they pressed went with the card before it: the keyboard goes on at this one.
  useEffect(() => {
    const at = document.activeElement;
    if (now && (at === document.body || at?.closest("[inert]"))) {
      article.current?.focus({ preventScroll: true });
    }
  }, [now]);
  return (
    <article
      aria-labelledby={id}
      inert={!(now || lying)}
      ref={article}
      tabIndex={-1}
      {...stylex.props(
        styles.card,
        styles.shade(deep),
        lying && styles.lying,
        flat && styles.flat,
        styles.at(
          `translate(${middle - spot.width / 2 + spot.x}px, ${spot.y - spot.height / 2}px) scale(${spot.scale}) rotate(${spot.turn}deg)`,
          spot.width,
          spot.height,
          spot.front
        ),
        place === "waits" && styles.waits,
        place === "out" && styles.out,
        lying && mine === true && styles.mine(full, deep),
        lying && mine === false && styles.dim
      )}
    >
      <Field
        card={card}
        dim={lying && mine === false}
        light={flat ? lightWide(spot) : null}
        opened={opened}
        setting={setting}
        wordless={now && !opened && !hasWords(spot, title)}
      />
      <Title
        draft={editing}
        fieldRef={fieldRef}
        flat={flat}
        id={id}
        leaveRef={leaveRef}
        onCommit={commitDraft}
        onDraft={setDraft}
        open={now}
        setting={setting}
        title={title}
      />
      {now ? (
        <Corners
          leaveRef={leaveRef}
          onBlurLeave={(related) => {
            if (related !== fieldRef.current) {
              commitDraft();
            }
          }}
          onLeaveOut={() => {
            setDraft(null);
            leaveCardOut();
          }}
          onOpen={onOpen}
          opened={opened}
          times={said.length}
        />
      ) : null}
      {lying ? (
        <button
          aria-labelledby={id}
          aria-pressed={mine === true}
          onBlur={() => {
            onLook(false);
          }}
          onClick={onPick}
          onFocus={() => {
            onLook(true);
          }}
          onPointerEnter={() => {
            onLook(true);
          }}
          onPointerLeave={() => {
            onLook(false);
          }}
          type="button"
          {...stylex.props(styles.whole, focusRing)}
        />
      ) : null}
    </article>
  );
};
