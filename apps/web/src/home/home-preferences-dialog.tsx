import type { HomePreferences } from "@grasp-os/shared/home-brief";
import { homeBriefLimits } from "@grasp-os/shared/home-brief";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { EyeIcon, EyeOffIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { Part, Sources } from "./home-preferences-parts.tsx";
import { RulePills, ruleLooks } from "./home-rule-pills.tsx";
import type { HomeSourceConnection } from "./home-sources.ts";

// Home's preferences, in a dialog over Home, on a draft that Save keeps
// (`home.savePreferences`) and Cancel, Escape or the cross drop. Three
// parts, each a title and a line: what Grasp looks for first and what it
// leaves out, each a field that adds a topic and the topics as pills
// (Show me's in green by an eye, Don't show me's in red by a crossed
// eye); then the connections the person uses, each on or off. None
// chosen is all of them, as core keeps it (`enabledConnectionIds`).

const styles = stylex.create({
  // Wider than a form's dialog, so a topic stays on one line; the sheet on a phone.
  popup: {
    width: {
      default: `min(36rem, 100% - 2 * ${space["6"]})`,
      [media.maxSm]: "100%",
    },
  },
  // The foot's line at its start, the actions at its end.
  note: { flexGrow: 1, marginInlineEnd: space["2"] },
  problem: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
});

/** What the dialog changes, and Save keeps. */
interface Draft {
  show: string[];
  hide: string[];
  /** The connections read; empty for all of them. */
  enabled: string[];
}

/** Topics in one list: the field that adds one, then each as a pill with its cross. */
const Topics = ({
  rules,
  list,
  title,
  line,
  placeholder,
  onChange,
}: {
  rules: readonly string[];
  list: "show" | "hide";
  title: string;
  line: string;
  placeholder: string;
  onChange: (rules: string[]) => void;
}) => {
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const look = ruleLooks[list];
  return (
    <Part
      line={line}
      mark={
        <span {...stylex.props(look.mark)}>
          <Icon icon={list === "show" ? EyeIcon : EyeOffIcon} />
        </span>
      }
      title={title}
    >
      <Input
        aria-label={title}
        maxLength={homeBriefLimits.maxRuleLength}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) {
            return;
          }
          const rule = typed.trim();
          const known = rules.some(
            (each) => each.toLowerCase() === rule.toLowerCase()
          );
          if (rule === "" || rules.length >= homeBriefLimits.maxRulesPerList) {
            return;
          }
          event.preventDefault();
          if (!known) {
            onChange([...rules, rule]);
          }
          setTyped("");
        }}
        onValueChange={setTyped}
        placeholder={placeholder}
        ref={field}
        value={typed}
      />
      <RulePills
        list={list}
        onRemove={(rule) => {
          onChange(rules.filter((each) => each !== rule));
          // The pill goes: the keyboard goes back to the field.
          field.current?.focus();
        }}
        rules={rules}
      />
    </Part>
  );
};

/** The dialog's inside, on its own draft from `preferences` each time it opens. */
const PreferencesForm = ({
  preferences,
  sources,
  onSaved,
}: {
  preferences: HomePreferences;
  sources: readonly HomeSourceConnection[];
  onSaved: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const known = new Set(sources.map(({ id }) => id));
  const [draft, setDraft] = useState<Draft>(() => ({
    show: preferences.focusRules,
    hide: preferences.muteRules,
    // A connection no longer used is no longer chosen.
    enabled: preferences.enabledConnectionIds.filter((id) => known.has(id)),
  }));
  const save = async () => {
    const saved = await run(
      async (session) =>
        await session.home.savePreferences({
          enabledConnectionIds: draft.enabled,
          focusRules: draft.show,
          muteRules: draft.hide,
        })
    );
    if (saved !== undefined) {
      onSaved();
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t`Home preferences`}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Topics
          line={t`Grasp looks for these first.`}
          list="show"
          onChange={(show) => {
            setDraft((was) => ({ ...was, show }));
          }}
          placeholder={t`Add a topic, like prep for my meetings, then press Enter`}
          rules={draft.show}
          title={t`Show me`}
        />
        <Topics
          line={t`Grasp leaves these out.`}
          list="hide"
          onChange={(hide) => {
            setDraft((was) => ({ ...was, hide }));
          }}
          placeholder={t`Add a topic, like recruiting reminders, then press Enter`}
          rules={draft.hide}
          title={t`Don't show me`}
        />
        <Sources
          enabled={draft.enabled}
          onChange={(enabled) => {
            setDraft((was) => ({ ...was, enabled }));
          }}
          sources={sources}
        />
        {failure === undefined ? null : (
          <p role="alert" {...stylex.props(styles.problem)}>
            {failure}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Text color="muted" size="sm" style={styles.note}>
          {t`Grasp follows these right away.`}
        </Text>
        <DialogClose>{t`Cancel`}</DialogClose>
        <Button
          disabled={busy}
          onClick={() => {
            void save();
          }}
          size="sm"
        >
          {t({ message: "Save", context: "applies Home's preferences" })}
        </Button>
      </DialogFooter>
    </>
  );
};

/** Home's preferences, in a dialog over Home while the person has them open. */
export const HomePreferencesDialog = ({
  open,
  round,
  onOpenChange,
  preferences,
  sources,
  onSaved,
}: {
  open: boolean;
  /** How often it was opened: each opening starts a fresh draft. */
  round: number;
  onOpenChange: (open: boolean) => void;
  preferences: HomePreferences;
  sources: readonly HomeSourceConnection[];
  onSaved: () => void;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent style={styles.popup}>
      <PreferencesForm
        key={round}
        onSaved={onSaved}
        preferences={preferences}
        sources={sources}
      />
    </DialogContent>
  </Dialog>
);
