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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Kbd } from "@grasp-os/ui/components/kbd";
import { Separator } from "@grasp-os/ui/components/separator";
import { EyeIcon, EyeOffIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { Part, Sources } from "./home-preferences-parts.tsx";
import { RulePills, ruleLooks } from "./home-rule-pills.tsx";
import type {
  HomeRecommendedSource,
  HomeSourceConnection,
} from "./home-sources.ts";

// Home's preferences, in a dialog over Home, on a draft that Save keeps
// (`home.savePreferences`) and Cancel, Escape or the cross drop. Three
// parts, a hairline between each, each a title and a short line: what
// Grasp looks for first and what it leaves out, each a field that adds a
// topic on Enter (its key at the field's end) and the topics as pills
// (Show me's in green by an eye, Don't show me's in red by a crossed
// eye); then the connections the person uses, each on or off, or the
// ones suggested to a person who uses none. None chosen means no reads,
// as core keeps it (`enabledConnectionIds`).

const styles = stylex.create({
  // Wider than a form's dialog, so a topic stays on one line; the sheet on a phone.
  popup: {
    width: {
      default: `min(36rem, 100% - 2 * ${space["6"]})`,
      [media.maxSm]: "100%",
    },
  },
  // The parts, with room between them and a hairline across it.
  parts: { display: "grid", rowGap: space["5"] },
  problem: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
});

/** What the dialog changes, and Save keeps. */
interface Draft {
  /** Compare with the version the person started editing, even if Home refreshes. */
  initial: HomePreferences;
  show: string[];
  hide: string[];
  /** The connections read; empty for none of them. */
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
  const { t } = useLingui();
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
      <InputGroup size="sm">
        <InputGroupInput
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
            if (
              rule === "" ||
              rules.length >= homeBriefLimits.maxRulesPerList
            ) {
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
        {/* Enter adds the topic: its key says so, where the field ends. */}
        <InputGroupAddon align="inline-end">
          <Kbd
            aria-label={t({ message: "Enter", context: "the keyboard key" })}
          >
            ↵
          </Kbd>
        </InputGroupAddon>
      </InputGroup>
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
  recommended,
  onSaved,
  onClose,
}: {
  preferences: HomePreferences;
  sources: readonly HomeSourceConnection[];
  recommended: readonly HomeRecommendedSource[];
  onSaved: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const known = new Set(sources.map(({ id }) => id));
  const [draft, setDraft] = useState<Draft>(() => ({
    initial: preferences,
    show: preferences.focusRules,
    hide: preferences.muteRules,
    // A connection no longer used is no longer chosen.
    enabled: preferences.enabledConnectionIds.filter((id) => known.has(id)),
  }));
  const save = async () => {
    const saved = await run(
      async (session) =>
        await session.home.savePreferences(
          {
            enabledConnectionIds: draft.enabled,
            focusRules: draft.show,
            muteRules: draft.hide,
          },
          draft.initial
        )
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
        <div {...stylex.props(styles.parts)}>
          <Topics
            line={t`Grasp looks for these first.`}
            list="show"
            onChange={(show) => {
              setDraft((was) => ({ ...was, show }));
            }}
            placeholder={t`e.g. prep for my meetings`}
            rules={draft.show}
            title={t`Show me`}
          />
          <Separator decorative />
          <Topics
            line={t`Grasp leaves these out.`}
            list="hide"
            onChange={(hide) => {
              setDraft((was) => ({ ...was, hide }));
            }}
            placeholder={t`e.g. recruiting reminders`}
            rules={draft.hide}
            title={t`Don't show me`}
          />
          <Separator decorative />
          <Sources
            enabled={draft.enabled}
            onChange={(enabled) => {
              setDraft((was) => ({ ...was, enabled }));
            }}
            onClose={onClose}
            recommended={recommended}
            sources={sources}
          />
        </div>
        {failure === undefined ? null : (
          <p role="alert" {...stylex.props(styles.problem)}>
            {failure}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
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
  recommended,
  onSaved,
}: {
  open: boolean;
  /** How often it was opened: each opening starts a fresh draft. */
  round: number;
  onOpenChange: (open: boolean) => void;
  preferences: HomePreferences;
  sources: readonly HomeSourceConnection[];
  /** The connectors suggested while the person uses none. */
  recommended: readonly HomeRecommendedSource[];
  onSaved: () => void;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent style={styles.popup}>
      <PreferencesForm
        key={round}
        onClose={() => {
          onOpenChange(false);
        }}
        onSaved={onSaved}
        preferences={preferences}
        recommended={recommended}
        sources={sources}
      />
    </DialogContent>
  </Dialog>
);
