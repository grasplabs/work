import type { ChatToolEvent } from "@grasp-os/shared/chat";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  ClockIcon,
  LayoutGridIcon,
  Icon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import { activeChat, setActiveChat } from "../chat/active-chat.ts";
import { focusChatBox } from "../chat/chat-panel.tsx";
import { makeSlotOf } from "../chat/chat-subject.ts";
import { useAskInChat, useChatMaking } from "../chat/global-chat.tsx";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { usePaletteNames } from "./agent-look.tsx";
import { agentTemplateOf } from "./agent-templates.ts";
import type { AgentTemplate, TemplatePreview } from "./agent-templates.ts";
import { AgentFigure, AgentFigureAura } from "./figure/agent-figure.tsx";
import type { FigureState } from "./figure/body.ts";
import { agentFigurePalettes, paletteColours } from "./figure/look.ts";
import type { AgentFigurePalette } from "./figure/look.ts";

// New agent (routes/_shell.agents.new.tsx): the agent's card taking shape
// on a calm studio ground, and Grasp's own chat docked beside it, in a slot
// of its own (chat/chat-subject.ts `makeSlotOf`), which makes the agent
// with core's agentSetup tools. Its first question starts the chat with
// what to make (`ChatMake`); the chat's address joins the page's (`chat`),
// so a reload keeps it.
//
// The card is the agent as it will stand on the Agents page: its eyeless
// orb in its own light, a serif name, its role and three quiet facts. At
// rest it is a teammate still to be made; a starting point rested on or
// focused previews the agent it would be; while the chat works, the orb
// thinks and the card says so. The colours under it are the person's to
// pick: the orb and the studio's light follow at once, and the sentence a
// starting point put in the chat's box asks for them. Once the chat has
// made the agent (`agentSetup.create`), the person lands on its page.

/** The starting points the studio offers under the card, by key. */
const starterKeys = ["invoices", "inbox", "report", "questions"] as const;

const starters: readonly AgentTemplate[] = starterKeys.flatMap((key) => {
  const found = agentTemplateOf(key);
  return found === undefined ? [] : [found];
});

/** The orb's colours before anything is picked or previewed. */
const restPalette: AgentFigurePalette = "ocean";

/** Narrower than this, the card stands its orb above its words. */
const NARROW = "@container (width < 34rem)";

const fadeUp = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  // The studio: the workspace's soft ground, lit from above in the orb's
  // own colours, faintly.
  place: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: colors.muted,
  },
  middle: {
    containerType: "inline-size",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    minHeight: "100%",
    boxSizing: "border-box",
    paddingBlock: space["10"],
    paddingInline: { default: space["6"], [NARROW]: space["4"] },
  },
  column: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["6"],
    width: "100%",
    maxWidth: "40rem",
  },
  // The card: an agent's portrait card, larger, its orb at its end.
  card: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto",
      [NARROW]: "minmax(0, 1fr)",
    },
    alignItems: "center",
    columnGap: space["6"],
    rowGap: space["4"],
    width: "100%",
    minHeight: "18rem",
    boxSizing: "border-box",
    padding: { default: space["8"], [NARROW]: space["6"] },
    overflow: "clip",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.background,
    boxShadow: shadow.md,
  },
  words: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  kicker: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  title: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textWrap: "balance",
    overflowWrap: "anywhere",
    color: colors.foreground,
  },
  role: {
    margin: 0,
    maxWidth: "26rem",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    letterSpacing: font.trackingUi,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
  // Words that change: each new one rises in, quickly; at once under
  // reduced motion (motionVars).
  fresh: {
    animationName: fadeUp,
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  facts: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
    margin: 0,
    marginBlockStart: space["2"],
    padding: 0,
    listStyle: "none",
  },
  // The orb, in its own halo, at the card's end; above the words where
  // the card is narrow.
  figure: {
    position: "relative",
    zIndex: 1,
    display: "grid",
    placeItems: "center",
    justifySelf: "center",
    order: { default: 0, [NARROW]: -1 },
    transitionProperty: "filter",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  status: {
    minHeight: font.textSmLine,
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
    textAlign: "center",
    color: colors.mutedForeground,
  },
  group: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  // One palette: a small round window onto its orb.
  swatch: {
    display: "grid",
    placeItems: "center",
    width: "2.25rem",
    height: "2.25rem",
    padding: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": {
        default: colors.border,
        [media.hover]: colors.borderStrongColor,
      },
    },
    borderRadius: radius.full,
    backgroundColor: colors.background,
    cursor: "pointer",
    transitionProperty: "border-color, box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  swatchPicked: {
    borderColor: {
      default: colors.foreground,
      ":hover": colors.foreground,
    },
    boxShadow: `0 0 0 1px ${colors.foreground}`,
  },
});

/** The studio's light and the orb's glow, in the palette's own colours. */
const lit = stylex.create({
  studio: (tint: string) => ({
    backgroundImage: `radial-gradient(60rem 32rem at 50% 30%, color-mix(in oklch, ${tint} 14%, transparent), transparent 70%)`,
  }),
  glow: (tint: string) => ({
    filter: `drop-shadow(0 0 2rem color-mix(in oklch, ${tint} 45%, transparent))`,
  }),
});

/** The light a palette casts: one of its brighter steps. */
const tintOf = (palette: AgentFigurePalette): string =>
  paletteColours(palette)[3] ?? colors.foreground;

/**
 * Keeps the chat's slot and the page's address as one: coming here, the
 * slot holds the chat the address names, or none, so New agent starts
 * afresh; once a question here starts a chat, the address names it.
 */
const useChatInAddress = (
  /** The chat the address names. */
  chat: string | undefined,
  /** The chat the slot shows now. */
  held: string | undefined
): void => {
  const navigate = useNavigate();
  const slot = makeSlotOf("agent");
  const entered = useRef(false);
  useEffect(() => {
    if (!entered.current) {
      entered.current = true;
      if (activeChat(slot) !== chat) {
        setActiveChat(chat, slot);
      }
      return;
    }
    // Read from the tab, not the render: never one it held before.
    const now = activeChat(slot);
    if (now !== undefined && now !== chat) {
      void navigate({
        to: "/agents/new",
        search: (before: Record<string, unknown>) => ({ ...before, chat: now }),
        replace: true,
      });
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `held` says when to look again
  }, [navigate, slot, chat, held]);
};

/** The agent the chat made since `after`, as its call of agentSetup says it. */
const madeSince = (
  tools: readonly ChatToolEvent[],
  after: string
): { id: string; name: string | undefined } | undefined => {
  const made = tools.findLast(
    (event) =>
      event.method === "agentSetup.create" &&
      event.outcome === "ok" &&
      event.target?.type === "agent" &&
      event.at >= after
  );
  if (made === undefined || made.target === null) {
    return undefined;
  }
  const { name } = made.summary;
  return {
    id: made.target.id,
    name: typeof name === "string" && name !== "" ? name : undefined,
  };
};

/** The card's three facts: whom it answers, its apps and when it works. */
const Facts = ({ preview }: { preview: TemplatePreview | undefined }) => {
  const { t, i18n } = useLingui();
  const audience: Record<TemplatePreview["audience"], string> = {
    team: t`For the team`,
    me: t`Just for you`,
  };
  const facts = [
    {
      key: "audience",
      icon: UsersIcon,
      words: preview === undefined ? t`Audience` : audience[preview.audience],
    },
    {
      key: "apps",
      icon: LayoutGridIcon,
      words: preview === undefined ? t`Apps` : i18n._(preview.apps),
    },
    {
      key: "schedule",
      icon: ClockIcon,
      words: preview === undefined ? t`Schedule` : i18n._(preview.schedule),
    },
  ];
  return (
    <ul aria-label={t`What it will have`} {...stylex.props(styles.facts)}>
      {facts.map((fact) => (
        <li key={fact.key}>
          <Badge
            icon={fact.icon}
            size="sm"
            variant={preview === undefined ? "outline" : "secondary"}
          >
            {fact.words}
          </Badge>
        </li>
      ))}
    </ul>
  );
};

/** The orb's colours to pick from, each a small window onto it. */
const Palettes = ({
  picked,
  onPick,
}: {
  picked: AgentFigurePalette | undefined;
  onPick: (palette: AgentFigurePalette) => void;
}) => {
  const { t } = useLingui();
  const names = usePaletteNames();
  return (
    <fieldset {...stylex.props(styles.group)}>
      <legend {...stylex.props(visuallyHidden)}>{t`Colours`}</legend>
      {agentFigurePalettes.map((palette) => {
        const chosen = picked === palette;
        return (
          <button
            aria-label={names[palette]}
            aria-pressed={chosen}
            key={palette}
            onClick={() => {
              onPick(palette);
            }}
            type="button"
            {...stylex.props(
              styles.swatch,
              chosen && styles.swatchPicked,
              focusRing
            )}
          >
            <AgentFigure look={{ shape: "orb", palette }} size="xs" />
          </button>
        );
      })}
    </fieldset>
  );
};

/** New agent: the card taking shape, its colours, starting points, and Grasp's chat beside it. */
export const NewAgentWorkspace = ({
  template,
  chat,
}: {
  /** The starting point whose sentence the chat's box starts with (agent-templates.ts). */
  template: string | undefined;
  /** The chat a question here started, kept over a reload. */
  chat: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const headingId = useId();
  const paletteNames = usePaletteNames();
  const name = t`New agent`;
  const { composer, chatId, running, tools } = useChatMaking("agent", name);
  useChatInAddress(chat, chatId);
  const askInChat = useAskInChat();
  const fromAddress = agentTemplateOf(template);
  // The starting point picked (from the address, or pressed here), and
  // the one rested on or focused now, which the card previews first.
  const [chosen, setChosen] = useState(fromAddress);
  const [hovered, setHovered] = useState<AgentTemplate>();
  // The colours the person picked: never taken over by a preview.
  const [picked, setPicked] = useState<AgentFigurePalette>();
  // What this page last put in the chat's box, and the sentence it was
  // made from, so new colours can ask again while the box still holds it.
  const offered = useRef<{ sentence: string; text: string } | undefined>(
    undefined
  );
  const preview = (hovered ?? chosen)?.preview;
  const palette = picked ?? preview?.palette ?? restPalette;
  const tint = tintOf(palette);
  /** `sentence` in the chat's box, asking for `colours` too. */
  /** `sentence`, asking for the orb in `colours` too. */
  const withColours = (sentence: string, colours: AgentFigurePalette) => {
    const colourName = paletteNames[colours];
    return `${sentence} ${t`Give its orb the ${colourName} colours.`}`;
  };
  /** `sentence` in the chat's box, asking for `colours` too. */
  const offer = (sentence: string, colours: AgentFigurePalette) => {
    if (askInChat === undefined) {
      return;
    }
    const text = withColours(sentence, colours);
    offered.current = { sentence, text };
    askInChat(text);
  };
  // The starting point's sentence the box starts with, in the colours
  // the card shows.
  const first =
    fromAddress === undefined
      ? undefined
      : {
          sentence: i18n._(fromAddress.prompt),
          palette: fromAddress.preview.palette,
        };
  const firstText =
    first === undefined
      ? undefined
      : withColours(first.sentence, first.palette);
  const firstSentence = first?.sentence;
  // The box starts with the starting point's sentence, in its colours, and
  // the cursor in it, unless a chat is under way here.
  const filled = useRef(false);
  useEffect(() => {
    if (
      composer === undefined ||
      chat !== undefined ||
      chatId !== undefined ||
      filled.current
    ) {
      return;
    }
    filled.current = true;
    if (firstSentence !== undefined && firstText !== undefined) {
      offered.current = { sentence: firstSentence, text: firstText };
      composer.onText(firstText);
    }
    focusChatBox();
  }, [composer, chat, chatId, firstSentence, firstText]);
  // The agent the chat made, once it has: made after the person came, so
  // coming back to this chat never takes them off again.
  const since = useRef<string | null>(null);
  const [made, setMade] = useState<{ id: string; name: string | undefined }>();
  useEffect(() => {
    const after = since.current ?? new Date().toISOString();
    since.current = after;
    const found = madeSince(tools, after);
    if (found === undefined) {
      return;
    }
    setMade(found);
    void navigate({ to: "/agents/$agent", params: { agent: found.id } });
  }, [navigate, tools]);
  let kicker = t`New agent`;
  let state: FigureState = "idle";
  let status = "";
  if (made !== undefined) {
    kicker = t`Ready`;
    state = "done";
    status = t`Opening your agent…`;
  } else if (running) {
    kicker = t`Taking shape`;
    state = "thinking";
    status = t`Shaping your agent's role and playbook…`;
  }
  const title =
    made?.name ??
    (preview === undefined ? t`A new teammate` : i18n._(preview.name));
  const role =
    preview === undefined
      ? t`Tell Grasp in the chat what it should do. Its name, role and card take shape here.`
      : i18n._(preview.role);
  const look = { shape: "orb", palette } as const;
  return (
    <ItemShell
      bar={
        <ItemBar
          back={{ label: t`Agents`, to: "/agents" }}
          name={name}
          state={
            <Badge size="sm" variant="secondary">
              {t`Draft`}
            </Badge>
          }
        />
      }
    >
      <section
        aria-labelledby={headingId}
        {...stylex.props(styles.place, lit.studio(tint))}
      >
        <div {...stylex.props(styles.middle)}>
          <div {...stylex.props(styles.column)}>
            <article
              aria-labelledby={headingId}
              data-slot="new-agent-card"
              {...stylex.props(styles.card)}
            >
              <AgentFigureAura
                bright={running ? 1 : 0.7}
                ground="page"
                look={look}
              />
              <div {...stylex.props(styles.words)}>
                <p
                  key={`kicker-${kicker}`}
                  {...stylex.props(styles.kicker, styles.fresh)}
                >
                  {kicker}
                </p>
                <h2
                  id={headingId}
                  key={`title-${title}`}
                  {...stylex.props(styles.title, styles.fresh)}
                >
                  {title}
                </h2>
                <p
                  key={`role-${role}`}
                  {...stylex.props(styles.role, styles.fresh)}
                >
                  {role}
                </p>
                <Facts preview={preview} />
              </div>
              <div {...stylex.props(styles.figure, running && lit.glow(tint))}>
                <AgentFigure look={look} size="xl" state={state} />
              </div>
            </article>
            <Palettes
              onPick={(each) => {
                setPicked(each);
                // The box still holds what this page put there: it asks
                // for the new colours instead.
                const before = offered.current;
                if (before !== undefined && composer?.text === before.text) {
                  offer(before.sentence, each);
                }
              }}
              picked={picked}
            />
            <p aria-live="polite" {...stylex.props(styles.status)}>
              {status}
            </p>
            {askInChat === undefined ? null : (
              <fieldset {...stylex.props(styles.group)}>
                <legend {...stylex.props(visuallyHidden)}>
                  {t`Start from an idea`}
                </legend>
                {starters.map((each) => (
                  <Button
                    aria-pressed={chosen?.key === each.key}
                    key={each.key}
                    onBlur={() => {
                      setHovered(undefined);
                    }}
                    onClick={() => {
                      setChosen(each);
                      offer(
                        i18n._(each.prompt),
                        picked ?? each.preview.palette
                      );
                      focusChatBox();
                    }}
                    onFocus={() => {
                      setHovered(each);
                    }}
                    onPointerEnter={() => {
                      setHovered(each);
                    }}
                    onPointerLeave={() => {
                      setHovered(undefined);
                    }}
                    size="sm"
                    variant={chosen?.key === each.key ? "secondary" : "outline"}
                  >
                    <Icon icon={each.icon} />
                    {i18n._(each.label)}
                  </Button>
                ))}
              </fieldset>
            )}
          </div>
        </div>
      </section>
    </ItemShell>
  );
};
