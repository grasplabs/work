import type { ChatMentionKind } from "@grasp-os/shared/chat-mentions";
import { Button } from "@grasp-os/ui/components/button";
import { Tabs, TabsList, TabsTrigger } from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InfoIcon, PlusIcon, XIcon } from "@grasp-os/ui/lib/icons";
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
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { TokenInputController } from "@ui-sdk/react/token-input";
import {
  TriggerMenu,
  TriggerMenuContent,
  TriggerMenuEmpty,
  TriggerMenuGroup,
  TriggerMenuGroupLabel,
  TriggerMenuItem,
  TriggerMenuList,
  TriggerMenuStatus,
} from "@ui-sdk/react/trigger-menu";
import type {
  TriggerMenuController,
  TriggerMenuItemState,
} from "@ui-sdk/react/trigger-menu";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import type { KeyboardEvent as PanelKeyEvent } from "react";

import { brands, isBrand } from "../../connections/brands.ts";
import { MentionRow } from "./mention-pills.tsx";
import {
  tokenOf,
  useMentionKinds,
  useMentionLists,
  useSkillSource,
  valueOf,
} from "./mentions.tsx";
import type { Mentionable, MentionList } from "./mentions.tsx";
import { createHeldEditor, openPanel } from "./panel-editor.ts";
import type { HeldEditor } from "./panel-editor.ts";

// What `/` and `@` open over the chat's box: the skills this chat can use,
// or what can be mentioned in it. One surface as wide as the box, standing
// on its top edge, which rises out of it; the box never moves, and its
// rounded corners stay in front. The words are typed in the box itself, so
// the focus stays there (UI SDK's Trigger Menu): typing narrows the list,
// the arrows walk it, Enter or Tab puts a token in, and nothing is sent.
// Shift+Tab goes from the words into the panel, to its tabs, its buttons
// and each skill's details, and the caret is held meanwhile
// (panel-editor.ts). A skill's details and New skill open over the panel,
// which is as it was once they close. It stands beside the box's form, not
// in it, so nothing pressed here sends the question.

const SkillPreviewDialog = lazy(async () => {
  const { SkillPreviewDialog: preview } =
    await import("./skill-preview-dialog.tsx");
  return { default: preview };
});

const NewSkillDialog = lazy(async () => {
  const { NewSkillDialog: dialog } =
    await import("../../brain/new-skill-dialog.tsx");
  return { default: dialog };
});

/** The kinds `@` offers, in the order of its tabs. */
const mentionKinds = [
  "app",
  "workflow",
  "person",
  "connector",
] as const satisfies readonly ChatMentionKind[];

/** The rows drawn of one section: typing finds the rest. */
const drawnRows = 50;

type Tab = "all" | (typeof mentionKinds)[number];

const isTab = (value: string | null): value is Tab =>
  value === "all" || mentionKinds.some((kind) => kind === value);

const skillKinds = ["skill"] as const satisfies readonly ChatMentionKind[];

const kindsOf = (trigger: string) =>
  trigger === "/" ? skillKinds : mentionKinds;

const CLOSING = ":is([data-ending-style])";
const BELOW = ":is([data-side=bottom])";
// The box's own corner, half its row: how far the panel reaches down behind its curve.
const CORNER = `calc(${space["2"]} + ${size.controlXs} / 2)`;

// Up from the box's top edge, a hair past the panel's height, and back.
const rise = stylex.keyframes({
  "0%": { insetBlockStart: "100%" },
  "70%": { insetBlockStart: "-1.2%" },
  "100%": { insetBlockStart: "0%" },
});
const sink = stylex.keyframes({
  from: { insetBlockStart: "0%" },
  to: { insetBlockStart: "100%" },
});
// The same from the box's foot, where there is no room over it.
const drop = stylex.keyframes({
  "0%": { insetBlockEnd: "100%" },
  "70%": { insetBlockEnd: "-1.2%" },
  "100%": { insetBlockEnd: "0%" },
});
const lift = stylex.keyframes({
  from: { insetBlockEnd: "0%" },
  to: { insetBlockEnd: "100%" },
});
// What it holds is uncovered as the surface passes it, never stretched.
const uncover = stylex.keyframes({
  "0%": { clipPath: "inset(100% 0 0 0)", opacity: 0 },
  "70%": { clipPath: "inset(0 0 0 0)", opacity: 1 },
  "100%": { clipPath: "inset(0 0 0 0)", opacity: 1 },
});
const uncoverDown = stylex.keyframes({
  "0%": { clipPath: "inset(0 0 100% 0)", opacity: 0 },
  "70%": { clipPath: "inset(0 0 0 0)", opacity: 1 },
  "100%": { clipPath: "inset(0 0 0 0)", opacity: 1 },
});
const cover = stylex.keyframes({
  from: { clipPath: "inset(0 0 0 0)", opacity: 1 },
  to: { clipPath: "inset(100% 0 0 0)", opacity: 0 },
});
const coverUp = stylex.keyframes({
  from: { clipPath: "inset(0 0 0 0)", opacity: 1 },
  to: { clipPath: "inset(0 0 100% 0)", opacity: 0 },
});

const styles = stylex.create({
  // As wide as the box and of one height, so typing never moves its head:
  // about six rows under it, or the room there is.
  panel: {
    boxSizing: "border-box",
    width: "var(--anchor-width)",
    height: "min(25rem, var(--available-height, 25rem))",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    overflow: "visible",
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    outline: "none",
  },
  // The surface alone rises, behind what it holds.
  surface: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: 0,
    insetBlockEnd: 0,
    borderStartStartRadius: {
      default: CORNER,
      [stylex.when.ancestor(BELOW)]: 0,
    },
    borderStartEndRadius: {
      default: CORNER,
      [stylex.when.ancestor(BELOW)]: 0,
    },
    borderEndStartRadius: {
      default: 0,
      [stylex.when.ancestor(BELOW)]: CORNER,
    },
    borderEndEndRadius: {
      default: 0,
      [stylex.when.ancestor(BELOW)]: CORNER,
    },
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: shadow.popupShadow,
    // No lift and no edge on the side where the box stands.
    clipPath: {
      default: `inset(calc(-1 * ${space["24"]}) calc(-1 * ${space["24"]}) 0)`,
      [stylex.when.ancestor(BELOW)]:
        `inset(0 calc(-1 * ${space["24"]}) calc(-1 * ${space["24"]}))`,
    },
    outline: {
      default: "none",
      [media.forcedColors]: `${size.hairline} solid CanvasText`,
    },
    animationName: {
      default: rise,
      [media.reducedMotion]: "none",
      [stylex.when.ancestor(CLOSING)]: {
        default: sink,
        [media.reducedMotion]: "none",
      },
      [stylex.when.ancestor(BELOW)]: {
        default: drop,
        [media.reducedMotion]: "none",
      },
      [stylex.when.ancestor(`${CLOSING}${BELOW}`)]: {
        default: lift,
        [media.reducedMotion]: "none",
      },
    },
    animationDuration: {
      default: duration.popup,
      [stylex.when.ancestor(CLOSING)]: duration.leave,
    },
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  // What shows of the panel beside the box's rounded corners, so the two
  // are one piece with the box in front: only the two notches are painted.
  notch: {
    position: "absolute",
    insetInline: `calc(-1 * ${size.hairline})`,
    insetBlockStart: {
      default: "100%",
      [stylex.when.ancestor(BELOW)]: "auto",
    },
    insetBlockEnd: {
      default: "auto",
      [stylex.when.ancestor(BELOW)]: "100%",
    },
    height: CORNER,
    boxSizing: "border-box",
    borderInlineWidth: size.hairline,
    borderInlineStyle: "solid",
    borderInlineColor: colors.border,
    backgroundColor: colors.popover,
    pointerEvents: "none",
    maskImage: {
      default: `radial-gradient(circle at 100% 100%, transparent ${CORNER}, black ${CORNER}), radial-gradient(circle at 0% 100%, transparent ${CORNER}, black ${CORNER})`,
      [stylex.when.ancestor(BELOW)]:
        `radial-gradient(circle at 100% 0%, transparent ${CORNER}, black ${CORNER}), radial-gradient(circle at 0% 0%, transparent ${CORNER}, black ${CORNER})`,
    },
    maskPosition: "left top, right top",
    maskRepeat: "no-repeat",
    maskSize: `${CORNER} ${CORNER}`,
    opacity: { default: 1, [stylex.when.ancestor(CLOSING)]: 0 },
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.leave,
    transitionTimingFunction: duration.ease,
  },
  held: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    animationName: {
      default: uncover,
      [media.reducedMotion]: "none",
      [stylex.when.ancestor(CLOSING)]: {
        default: cover,
        [media.reducedMotion]: "none",
      },
      [stylex.when.ancestor(BELOW)]: {
        default: uncoverDown,
        [media.reducedMotion]: "none",
      },
      [stylex.when.ancestor(`${CLOSING}${BELOW}`)]: {
        default: coverUp,
        [media.reducedMotion]: "none",
      },
    },
    animationDuration: {
      default: duration.popup,
      [stylex.when.ancestor(CLOSING)]: duration.leave,
    },
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  head: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
    paddingBlockStart: space["3"],
    paddingBlockEnd: space["2"],
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["3"],
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
  },
  tabs: { flexShrink: 0, minWidth: 0, marginInline: space["4"] },
  // The list scrolls under a head that stays.
  list: {
    flexGrow: 1,
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingInline: space["2"],
    paddingBlockStart: space["1"],
    paddingBlockEnd: space["3"],
    scrollPaddingBlock: space["3"],
  },
  group: {
    paddingInline: space["2"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  row: { position: "relative" },
  item: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minHeight: { default: null, [media.pointerCoarse]: size.tapTarget },
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    cursor: "pointer",
    userSelect: "none",
    outline: "none",
    transitionProperty: {
      default: "background-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // Its words end before the button at its end.
  detailed: { paddingInlineEnd: space["12"] },
  highlighted: {
    forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
    backgroundColor: {
      default: colors.accent,
      [media.forcedColors]: "Highlight",
    },
    color: {
      default: colors.foreground,
      [media.forcedColors]: "HighlightText",
    },
  },
  // On the row the person is on, or where the focus is; on touch, always.
  details: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: space["2"],
    display: "flex",
    alignItems: "center",
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        ":focus-within": 1,
        ":hover": 1,
        [stylex.when.siblingBefore(":is([data-highlighted])")]: 1,
      },
    },
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  said: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexShrink: 0,
    gap: space["2"],
    minHeight: size.controlSm,
    paddingInline: space["4"],
    paddingBlockStart: space["2"],
  },
});

/** What typing looks in: what a thing is called, its own name, its maker and what it is for. */
const matches = (item: Mentionable, query: string): boolean => {
  const { label, description, provider, skill } = item;
  const wanted = query.toLocaleLowerCase();
  return [
    label,
    description,
    provider,
    provider !== undefined && isBrand(provider)
      ? brands[provider].name
      : undefined,
    skill?.name,
  ].some((words) => words?.toLocaleLowerCase().includes(wanted) === true);
};

interface Section {
  label: string;
  /** The first of them, which are drawn. */
  items: Mentionable[];
  /** How many come after those. */
  more: number;
}

/** The rows the panel shows, in sections: skills by whose they are, the rest by kind. */
const useSections = () => {
  const sourceOf = useSkillSource();
  const kinds = useMentionKinds();
  return (
    shown: readonly ChatMentionKind[],
    lists: Partial<Record<ChatMentionKind, MentionList>>,
    query: string
  ): Section[] => {
    const items = shown.flatMap((kind) => {
      const list = lists[kind];
      return list?.state === "ready"
        ? list.items.filter((item) => matches(item, query))
        : [];
    });
    return [
      ...Map.groupBy(items, (item) =>
        item.skill === undefined ? kinds[item.kind].label : sourceOf(item.skill)
      ),
    ].map(([label, each]) => ({
      label,
      items: each.slice(0, drawnRows),
      more: Math.max(0, each.length - drawnRows),
    }));
  };
};

const Row = ({
  mention,
  onDetails,
}: {
  mention: Mentionable;
  onDetails: ((mention: Mentionable) => void) | undefined;
}) => {
  const { t } = useLingui();
  const { label } = mention;
  return (
    <div role="presentation" {...stylex.props(styles.row)}>
      <TriggerMenuItem
        label={label}
        value={valueOf(mention)}
        className={({ highlighted }: TriggerMenuItemState) =>
          stylex.props(
            stylex.defaultMarker(),
            styles.item,
            onDetails !== undefined && styles.detailed,
            highlighted && styles.highlighted
          ).className
        }
      >
        <MentionRow description={mention.description} mention={mention} />
      </TriggerMenuItem>
      {onDetails === undefined ? null : (
        <span {...stylex.props(styles.details)}>
          <Button
            aria-label={t`About ${label}`}
            onClick={() => {
              onDetails(mention);
            }}
            size="icon-sm"
            tooltip={false}
            type="button"
            variant="ghost"
          >
            <Icon icon={InfoIcon} />
          </Button>
        </span>
      )}
    </div>
  );
};

/** What the panel says when it has no rows. */
const useNothing = () => {
  const { t } = useLingui();
  return ({
    loading,
    query,
    skills,
  }: {
    loading: boolean;
    query: string;
    skills: boolean;
  }): string => {
    if (loading) {
      return skills ? t`Loading your skills…` : t`Loading…`;
    }
    if (query !== "") {
      return skills
        ? t`No skills match “${query}”`
        : t`Nothing matches “${query}”`;
    }
    return skills ? t`No skills yet` : t`Nothing to mention here yet`;
  };
};

/** The focus goes from the words into the open panel with Shift+Tab: to its tabs, else its first button. */
const useWayIn = (open: boolean, editor: HeldEditor, panelId: string) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Tab" ||
        !event.shiftKey ||
        event.isComposing ||
        !(event.target instanceof Node) ||
        editor.element?.contains(event.target) !== true
      ) {
        return;
      }
      const panel = openPanel(panelId);
      const first =
        panel?.querySelector<HTMLElement>("[role=tab][aria-selected=true]") ??
        panel?.querySelector<HTMLElement>("button");
      if (first) {
        event.preventDefault();
        first.focus();
      }
    };
    if (open) {
      document.addEventListener("keydown", onKey, true);
    }
    return () => {
      document.removeEventListener("keydown", onKey, true);
    };
  }, [editor, open, panelId]);
};

/**
 * The way back from the panel to the words: Down or Enter on a tab, to go
 * on in the list it narrowed, and Tab past the panel's last control.
 */
const goesBack = ({ key, shiftKey, target, currentTarget }: PanelKeyEvent) => {
  if (!(target instanceof Element)) {
    return false;
  }
  if (key === "ArrowDown" || key === "Enter") {
    return target.closest("[role=tab]") !== null;
  }
  return (
    key === "Tab" &&
    !shiftKey &&
    [
      ...currentTarget.querySelectorAll(
        ":is(button, a[href]):not([tabindex='-1'])"
      ),
    ].at(-1) === target
  );
};

export const MentionPanel = ({
  chatId,
  controller,
  menu,
}: {
  chatId: string | undefined;
  /** The box's text. */
  controller: TokenInputController;
  /** Opens the panel from elsewhere: the + menu's Add a mention. */
  menu: TriggerMenuController;
}) => {
  const { t } = useLingui();
  const kinds = useMentionKinds();
  const sectionsOf = useSections();
  const nothing = useNothing();
  const { lists, load } = useMentionLists(chatId);
  const panelId = useId();
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [editor] = useState(() => createHeldEditor(controller, panelId));
  const [open, setOpen] = useState(false);
  // What it shows, kept while it closes: the menu itself forgets at once.
  const [shown, setShown] = useState({ trigger: "/", query: "" });
  const [tab, setTab] = useState<Tab>("all");
  // Where × closed it: typing on in those words leaves it closed, as
  // Escape does.
  const [closedAt, setClosedAt] = useState<number>();
  /** The dialog over it, and the skill looked at last. */
  const [over, setOver] = useState<"preview" | "new">();
  const [looked, setLooked] = useState<Mentionable>();
  const [wrote, setWrote] = useState(false);
  useWayIn(open, editor, panelId);
  useLayoutEffect(() => {
    editor.cover(over !== undefined);
  }, [editor, over]);

  const skills = shown.trigger === "/";
  const tabKinds = tab === "all" ? mentionKinds : [tab];
  const shownKinds = skills ? skillKinds : tabKinds;
  const sections = sectionsOf(shownKinds, lists, shown.query);
  const count = sections.reduce(
    (sum, { items, more }) => sum + items.length + more,
    0
  );
  const loading = shownKinds.some((kind) => lists[kind]?.state === "loading");
  const failed = shownKinds.filter((kind) => lists[kind]?.state === "failed");
  const empty = nothing({ loading, query: shown.query, skills });
  const unread = skills
    ? t`Your skills couldn't be loaded.`
    : t`Some of this couldn't be loaded.`;
  const found = t`${plural(count, { one: "# result", other: "# results" })}`;
  // What a screen reader hears as the list changes; with no rows, the list's own line says why.
  const heard = [
    ...(failed.length > 0 ? [unread] : []),
    ...(count > 0 ? [found] : []),
    ...(sections.some(({ more }) => more > 0)
      ? [t`Type to find the ones not shown.`]
      : []),
  ].join(" ");
  const spoken = t`mention`;

  const insertOf = (mention: Mentionable) => {
    const token = tokenOf(mention);
    return {
      ...token,
      // What a screen reader says after the token's label.
      data: {
        ...token.data,
        description: mention.kind === "skill" ? kinds.skill.label : spoken,
      },
    };
  };
  const insert = ({ value }: { value: unknown }) => {
    const mention = sections
      .flatMap(({ items }) => items)
      .find((each) => valueOf(each) === value);
    return mention === undefined ? "" : insertOf(mention);
  };
  /** Closes `dialog` alone: a save may end once another stands in its place. */
  const closeOver = (dialog: "preview" | "new") => {
    setOver((now) => (now === dialog ? undefined : now));
  };
  const close = () => {
    setClosedAt(menu.getMatch()?.start);
    editor.refocus();
    menu.close();
  };
  const finalFocus = () => editor.element;

  return (
    <>
      <TriggerMenu
        controller={menu}
        // A dialog over it has the focus and the presses: it stays.
        dismissible={over === undefined}
        editor={editor}
        onOpenChange={(next, details) => {
          if (!next) {
            setOpen(false);
            // One Escape does one thing: nothing else on the page hears it.
            if (details.reason === "escape-key") {
              details.event?.preventDefault();
              details.event?.stopImmediatePropagation();
            }
            editor.refocusFromPanel();
            return;
          }
          const query = menu.getQuery();
          if (query !== "" && menu.getMatch()?.start === closedAt) {
            details.cancel();
            return;
          }
          const trigger = details.trigger ?? "/";
          setClosedAt(undefined);
          setOpen(true);
          setShown({ trigger, query });
          setTab("all");
          load(kindsOf(trigger));
        }}
        onQueryChange={(query, { trigger }) => {
          setShown({ trigger, query });
        }}
        onSelect={() => {
          editor.refocusFromPanel();
        }}
        // Silent: the status below says it, in the page's language.
        pendingAnnouncement=""
        status={loading ? "loading" : "idle"}
        triggers={[
          { char: "/", type: "skill", filter: () => true, insert },
          { char: "@", type: "mention", filter: () => true, insert },
        ]}
      >
        <TriggerMenuStatus {...stylex.props(visuallyHidden)}>
          {open ? heard : ""}
        </TriggerMenuStatus>
        <TriggerMenuContent
          align="start"
          anchor={{
            getBoundingClientRect: () =>
              (
                editor.element?.closest("fieldset") ?? editor.element
              )?.getBoundingClientRect() ?? new DOMRect(),
          }}
          collisionPadding={4}
          data-mention-panel={panelId}
          onBlur={() => {
            editor.settle();
          }}
          onKeyDown={(event) => {
            if (goesBack(event)) {
              event.preventDefault();
              editor.refocus();
            }
          }}
          side="top"
          sideOffset={0}
          {...stylex.props(stylex.defaultMarker(), styles.panel)}
        >
          <div aria-hidden="true" {...stylex.props(styles.surface)} />
          <div aria-hidden="true" {...stylex.props(styles.notch)} />
          <div {...stylex.props(styles.held)}>
            <div {...stylex.props(styles.head)}>
              <p {...stylex.props(styles.title)}>
                {skills ? kinds.skill.label : <Trans>Mention</Trans>}
              </p>
              {skills ? (
                <>
                  <Button
                    onClick={() => {
                      setWrote(true);
                      setOver("new");
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <Icon icon={PlusIcon} />
                    <Trans>New skill</Trans>
                  </Button>
                  <Button asChild size="xs" variant="ghost">
                    <Link
                      onClick={() => {
                        menu.close();
                      }}
                      to="/brain/skills"
                    >
                      <Trans>Browse all</Trans>
                    </Link>
                  </Button>
                </>
              ) : null}
              <Button
                aria-label={t`Close`}
                onClick={close}
                size="icon-xs"
                tooltip={false}
                type="button"
                variant="ghost"
              >
                <Icon icon={XIcon} />
              </Button>
            </div>
            {skills ? null : (
              // A pressed tab takes the focus: it goes back to the words, to type on.
              <div
                onClick={({ detail }) => {
                  if (detail > 0) {
                    editor.refocus();
                  }
                }}
                role="presentation"
                {...stylex.props(styles.tabs)}
              >
                <Tabs
                  onValueChange={(value) => {
                    if (isTab(value)) {
                      setTab(value);
                    }
                  }}
                  value={tab}
                >
                  <TabsList aria-label={t`What to mention`} variant="line">
                    <TabsTrigger value="all">
                      {t({ message: "All", context: "what to mention" })}
                    </TabsTrigger>
                    {mentionKinds.map((kind) => (
                      <TabsTrigger key={kind} value={kind}>
                        {kinds[kind].label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
            )}
            {failed.length === 0 ? null : (
              <div {...stylex.props(styles.said)}>
                <Text as="span" color="muted" size="sm">
                  {unread}
                </Text>
                <Button
                  onClick={() => {
                    load(failed);
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <Trans>Try again</Trans>
                </Button>
              </div>
            )}
            {/* Always there, so the panel stays while nothing matches. */}
            <TriggerMenuEmpty>
              {() =>
                count > 0 || (failed.length > 0 && !loading) ? null : (
                  <div {...stylex.props(styles.said)}>
                    <Text as="span" color="muted" size="sm">
                      {empty}
                    </Text>
                  </div>
                )
              }
            </TriggerMenuEmpty>
            <TriggerMenuList {...stylex.props(styles.list)}>
              {sections.map(({ label, items, more }) => (
                <TriggerMenuGroup key={label}>
                  {/* Under a tab of its own, its kind is said already. */}
                  {skills || tab === "all" ? (
                    <TriggerMenuGroupLabel {...stylex.props(styles.group)}>
                      {label}
                    </TriggerMenuGroupLabel>
                  ) : null}
                  {items.map((mention) => (
                    <Row
                      key={valueOf(mention)}
                      mention={mention}
                      onDetails={
                        skills
                          ? (each) => {
                              setLooked(each);
                              setOver("preview");
                            }
                          : undefined
                      }
                    />
                  ))}
                  {/* Not a row, so no part of the list to a screen reader: the status says it. */}
                  {more > 0 ? (
                    <div aria-hidden="true" {...stylex.props(styles.said)}>
                      <Text as="span" color="muted" size="sm">
                        <Plural
                          one="And # more. Type to find it."
                          other="And # more. Type to find them."
                          value={more}
                        />
                      </Text>
                    </div>
                  ) : null}
                </TriggerMenuGroup>
              ))}
            </TriggerMenuList>
          </div>
        </TriggerMenuContent>
      </TriggerMenu>
      <Suspense fallback={null}>
        {looked === undefined ? null : (
          <SkillPreviewDialog
            finalFocus={finalFocus}
            mention={looked}
            onClose={() => {
              closeOver("preview");
            }}
            onUse={() => {
              const match = menu.getMatch();
              if (match !== null) {
                // Only the query goes; the rest of the question stays.
                const { start, end } = match;
                editor.onReturn(() => {
                  editor.replace({ start, end }, insertOf(looked));
                });
              }
              closeOver("preview");
            }}
            open={over === "preview"}
          />
        )}
        {wrote ? (
          <NewSkillDialog
            finalFocus={finalFocus}
            onClose={() => {
              closeOver("new");
            }}
            onSaved={() => {
              load(skillKinds);
              closeOver("new");
            }}
            open={over === "new"}
          />
        ) : null}
      </Suspense>
    </>
  );
};
