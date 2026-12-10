import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Heading } from "@grasp-os/ui/components/heading";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  EyeIcon,
  EyeOffIcon,
  Icon,
  SlidersHorizontalIcon,
  UndoIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { apps, toolCards } from "./apps.tsx";
import type { CleanApp } from "./apps.tsx";
import { dayIds } from "./day-lives.ts";
import { arrange, sourceKeys, topic, usePreferences } from "./preferences.ts";
import type { RuleList, SourceKey, Tuned } from "./preferences.ts";
import type { ToolDay } from "./sample-tools.ts";

// Home's preferences: a popup over the day, on a draft that Save applies
// at once and Cancel, Escape or the cross drop. Three parts, each a title
// and a line: what Grasp looks for first and what it leaves out, each a
// field that adds a topic and the topics as pills, Show me's in green by
// an eye and Don't show me's in red by a crossed eye, so the two are told
// apart at a glance; then the apps it reads, each on or off.

const styles = stylex.create({
  // Wider than a form's dialog, so a topic stays on one line; the sheet on a phone.
  popup: {
    width: {
      default: `min(36rem, 100% - 2 * ${space["6"]})`,
      [media.maxSm]: "100%",
    },
  },
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  // The title with its mark before it, in the list's colour.
  titled: { display: "flex", alignItems: "center", gap: space["2"] },
  pills: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  // A topic: a label's pill, tinted for its list, its cross at its end.
  pill: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    maxWidth: "100%",
    height: size.badgeLabelHeight,
    paddingInlineStart: space.badgeLabelPadding,
    paddingInlineEnd: space["1"],
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    // Forced colours drop the tint: a line keeps the pill.
    outline: { default: "none", [media.forcedColors]: "1px solid" },
    outlineOffset: -1,
  },
  words: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  remove: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    color: "inherit",
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: null,
        [media.hover]: "color-mix(in oklab, currentColor 14%, transparent)",
      },
    },
    opacity: { default: 0.75, ":hover": 1 },
    cursor: "pointer",
    transitionProperty: "background-color, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Tune Home pill under the day's list, matching Show all and Later.
  tune: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: size.badgeLabelHeight,
    margin: 0,
    paddingInline: space.badgeLabelPadding,
    borderWidth: 0,
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: size.borderStrong,
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The foot's line at its start, the actions at its end.
  note: { flexGrow: 1, marginInlineEnd: space["2"] },
  // What the preferences leave out, and its buttons, wrapping where narrow.
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["2"],
  },
  grow: { flexGrow: 1, minWidth: 0 },
});

/** Each list's colour: what Grasp looks for in green, what it leaves out in red. */
const tones = stylex.create({
  show: {
    color: colors.success,
    backgroundColor: colors.successSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.success} 32%, transparent)`,
  },
  hide: {
    color: colors.destructive,
    backgroundColor: colors.destructiveSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.destructive} 32%, transparent)`,
  },
  // The title's mark: the colour alone, no fill.
  showMark: { display: "inline-flex", color: colors.success },
  hideMark: { display: "inline-flex", color: colors.destructive },
});

/** Every source's app: its mark and its name. */
const useSourceApps = (tools: ToolDay): Record<SourceKey, CleanApp> => {
  const { t } = useLingui();
  const others = toolCards(tools, t`Approve`, t`Approve leave`);
  const byId = (id: string): CleanApp => {
    const found = others.find(({ card }) => card.id === id);
    return found?.app ?? { name: id, line: "", href: "" };
  };
  return {
    gmail: apps.gmail,
    calendar: {
      ...apps.calendar,
      name: t({
        message: "Google Calendar",
        context: "the product's name, as Google calls it in this language",
      }),
    },
    slack: apps.slack,
    attio: apps.attio,
    sharepoint: byId("sharepoint"),
    notion: byId("notion"),
    linear: byId("linear"),
    docs: byId("docs"),
    hubspot: byId("hubspot"),
    asana: byId("asana"),
    zoom: byId("zoom"),
    figma: byId("figma"),
    teams: byId("teams"),
    other: byId("other"),
  };
};

/** Home's button for its preferences, tucked cleanly under the day's list. */
export const TuneButton = () => {
  const { t } = useLingui();
  const { setOpen } = usePreferences();
  return (
    <button
      aria-haspopup="dialog"
      onClick={() => {
        setOpen(true);
      }}
      type="button"
      {...stylex.props(styles.tune, focusRing)}
    >
      <Icon icon={SlidersHorizontalIcon} />
      {t({ message: "Tune Home", context: "opens Home's preferences" })}
    </button>
  );
};

/**
 * What the preferences leave out of the day, and the ways back: Undo for
 * a topic just made from a card, Show hidden (then Hide again), and Reset.
 * Nothing while they leave nothing out.
 */
export const TuneStatus = () => {
  const { t } = useLingui();
  const { preferences, tuning, reveal, reset, undo } = usePreferences();
  const { shown, hidden } = arrange(
    dayIds.map((id) => ({ id })),
    preferences
  );
  const total = dayIds.length;
  const count = shown.length;
  const left = hidden.length;
  if (left === 0 && !preferences.revealed) {
    return null;
  }
  const said = preferences.revealed
    ? plural(left, {
        0: "Showing everything",
        one: "Showing everything, # card your preferences leave out too",
        other: "Showing everything, # cards your preferences leave out too",
      })
    : plural(left, {
        one: `Showing ${count} of ${total} · # hidden by your preferences`,
        other: `Showing ${count} of ${total} · # hidden by your preferences`,
      });
  return (
    <output {...stylex.props(styles.status)}>
      <span {...stylex.props(styles.grow)}>
        <Text as="span" color="muted" size="sm">
          {said}
        </Text>
      </span>
      {tuning.added === undefined ? null : (
        <Button onClick={undo} size="sm" variant="ghost">
          <Icon icon={UndoIcon} />
          {t({ message: "Undo", context: "takes back a rule just added" })}
        </Button>
      )}
      {left === 0 ? null : (
        <Button
          onClick={() => {
            reveal(!preferences.revealed);
          }}
          size="sm"
          variant="ghost"
        >
          <Icon icon={preferences.revealed ? EyeOffIcon : EyeIcon} />
          {preferences.revealed ? t`Hide again` : t`Show hidden`}
        </Button>
      )}
      <Button onClick={reset} size="sm" variant="ghost">
        {t({ message: "Reset", context: "Home's preferences as they started" })}
      </Button>
    </output>
  );
};

/** A part of the popup: its title (with a mark before it), its line, and what it holds. */
const Part = ({
  title,
  line,
  mark,
  children,
}: {
  title: string;
  line: string;
  mark?: ReactNode;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.part)}>
      <div {...stylex.props(styles.said)}>
        <div {...stylex.props(styles.titled)}>
          {mark}
          <Heading id={id} level={3} size="2xs">
            {title}
          </Heading>
        </div>
        <Text color="muted" size="sm">
          {line}
        </Text>
      </div>
      {children}
    </section>
  );
};

/** Each list's mark and tint. */
const looks: Record<
  RuleList,
  { icon: IconData; mark: stylex.StyleXStyles; pill: stylex.StyleXStyles }
> = {
  show: { icon: EyeIcon, mark: tones.showMark, pill: tones.show },
  hide: { icon: EyeOffIcon, mark: tones.hideMark, pill: tones.hide },
};

/** Topics in one list: the field that adds one, then each as a pill with its cross. */
const Topics = ({
  draft,
  list,
  title,
  line,
  placeholder,
}: {
  draft: Tuned;
  list: RuleList;
  title: string;
  line: string;
  placeholder: string;
}) => {
  const { t } = useLingui();
  const { redraft } = usePreferences();
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const rules = draft[list];
  const look = looks[list];
  return (
    <Part
      line={line}
      mark={
        <span {...stylex.props(look.mark)}>
          <Icon icon={look.icon} />
        </span>
      }
      title={title}
    >
      <Input
        aria-label={title}
        ref={field}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) {
            return;
          }
          const rule = topic(typed);
          if (rule !== undefined) {
            event.preventDefault();
            redraft((was) => ({ ...was, [list]: [...was[list], rule] }));
            setTyped("");
          }
        }}
        onValueChange={setTyped}
        placeholder={placeholder}
        value={typed}
      />
      {rules.length === 0 ? null : (
        <div {...stylex.props(styles.pills)}>
          {rules.map((rule) => {
            const words = rule.text;
            return (
              <span key={rule.id} {...stylex.props(styles.pill, look.pill)}>
                <span title={words} {...stylex.props(styles.words)}>
                  {words}
                </span>
                <button
                  aria-label={t`Remove ${words}`}
                  onClick={() => {
                    redraft((was) => ({
                      ...was,
                      [list]: was[list].filter(({ id }) => id !== rule.id),
                    }));
                    // The pill goes: the keyboard goes back to the field.
                    field.current?.focus();
                  }}
                  type="button"
                  {...stylex.props(styles.remove, focusRing)}
                >
                  <Icon icon={XIcon} />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </Part>
  );
};

/** The apps Grasp reads, each with its mark, its name and its switch. */
const Sources = ({ draft, tools }: { draft: Tuned; tools: ToolDay }) => {
  const { t } = useLingui();
  const { redraft } = usePreferences();
  const sourceApps = useSourceApps(tools);
  const title = t({ message: "Sources", context: "the apps Home reads" });
  return (
    <Part line={t`Grasp reads these when they involve you.`} title={title}>
      <Card padding="none" variant="outline">
        <ItemGroup aria-label={title} separated>
          {sourceKeys.map((source) => {
            const app = sourceApps[source];
            return (
              <Item key={source} size="xs">
                <ItemMedia>
                  <BrandIcon
                    decorative
                    logo={app.mark}
                    name={app.name}
                    size="sm"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{app.name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={app.name}
                    checked={!draft.off.includes(source)}
                    onCheckedChange={(on) => {
                      redraft((was) => ({
                        ...was,
                        off: on
                          ? was.off.filter((key) => key !== source)
                          : [...was.off, source],
                      }));
                    }}
                  />
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      </Card>
    </Part>
  );
};

/** Home's preferences, in a popup over the day while the person has them open. */
export const PreferencesPanel = ({ tools }: { tools: ToolDay }) => {
  const { t } = useLingui();
  const { tuning, setOpen, save } = usePreferences();
  const { draft } = tuning;
  return (
    <Dialog onOpenChange={setOpen} open={tuning.open}>
      <DialogContent style={styles.popup}>
        <DialogHeader>
          <DialogTitle>{t`Home preferences`}</DialogTitle>
        </DialogHeader>
        {draft === undefined ? null : (
          <DialogBody>
            <Topics
              draft={draft}
              line={t`Grasp looks for these first.`}
              list="show"
              placeholder={t`Add a topic, like prep for my meetings, then press Enter`}
              title={t`Show me`}
            />
            <Topics
              draft={draft}
              line={t`Grasp leaves these out.`}
              list="hide"
              placeholder={t`Add a topic, like recruiting reminders, then press Enter`}
              title={t`Don't show me`}
            />
            <Sources draft={draft} tools={tools} />
          </DialogBody>
        )}
        <DialogFooter>
          <Text color="muted" size="sm" style={styles.note}>
            {t`Grasp follows these right away.`}
          </Text>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button onClick={save} size="sm">
            {t({ message: "Save", context: "applies Home's preferences" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
