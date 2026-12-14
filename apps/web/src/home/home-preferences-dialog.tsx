import type { CatalogEntry, ListedConnection } from "@grasp-os/shared/connect";
import { homePreferencesLimits } from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Kbd } from "@grasp-os/ui/components/kbd";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { EyeIcon, EyeOffIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import type { Integration } from "../connections/integrations.ts";
import { suitesOf } from "../connections/personal-suite.ts";
import type { CoreConnection } from "../core-connection.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { Part, Sources } from "./home-preferences-parts.tsx";
import type { HomeSourceConnection } from "./home-preferences-parts.tsx";
import { RulePills, ruleLooks } from "./home-rule-pills.tsx";

// Home's preferences, in a dialog over Home, on a draft that Save keeps
// and Cancel, Escape or the cross drop. Each opening reads what core keeps
// (`home.preferences`, with its version, and `home.choosable`), and Save
// names that version (`home.setPreferences`), so a window that read them
// before another saved is refused and keeps its draft. Three parts, a
// hairline between each, each a title and a short line: what Grasp looks
// for first and what it leaves out, each a field that adds a topic on
// Enter (its key at the field's end) and the topics as pills (Show me's in
// green by an eye, Don't show me's in red by a crossed eye); then the
// connections the person may choose, each on or off as core keeps it, or
// the work accounts suggested to a person who uses none.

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
  words: { flexBasis: 0 },
  line: { display: "block" },
});

/** What an opening read: the choices kept, the connections to choose from, and what to suggest. */
interface Read {
  view: HomePreferencesView;
  sources: HomeSourceConnection[];
  /** The work accounts to suggest while the person has nothing to choose. */
  suites: Integration[];
}

/** Each connection the person may choose, marked as the catalog marks its app. */
const sourcesOf = (
  choosable: readonly ChoosableConnection[],
  listed: readonly ListedConnection[],
  entries: readonly CatalogEntry[]
): HomeSourceConnection[] => {
  const connections = new Map(listed.map((each) => [each.id, each]));
  const apps = new Map(
    entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
  );
  return choosable.map(({ id, name, account }) => {
    const connection = connections.get(id);
    const app =
      connection === undefined
        ? undefined
        : apps.get(`${connection.source}:${connection.provider}`);
    return {
      id,
      source: {
        id: connection?.provider ?? name,
        name,
        logo: app?.logo ?? null,
        account,
      },
    };
  });
};

/**
 * The choices kept and the connections to choose from, or that they
 * didn't load. The catalog and the person's connections only mark the
 * rows and suggest work accounts: without them the rows go unmarked.
 */
const readPreferences = async (
  core: CoreConnection
): Promise<Read | "failed"> => {
  const [view, choosable, listed, catalog] = await Promise.all([
    loadFromCore(core, async (session) => await session.home.preferences()),
    loadFromCore(core, async (session) => await session.home.choosable()),
    loadFromCore(core, async (session) => await session.connections.list()),
    loadFromCore(core, async (session) => await session.connections.catalog()),
  ]);
  if (view.state !== "ready" || choosable.state !== "ready") {
    return "failed";
  }
  const entries = catalog.state === "ready" ? catalog.data.entries : [];
  return {
    view: view.data,
    sources: sourcesOf(
      choosable.data,
      listed.state === "ready" ? listed.data : [],
      entries
    ),
    suites: choosable.data.length === 0 ? suitesOf(entries) : [],
  };
};

/** What opening `round` read, and which attempt of it. */
interface Answer {
  round: number;
  attempt: number;
  read: Read | "failed";
}

/**
 * What the dialog shows, read afresh each opening (`round`) and each time
 * the person asks again: `undefined` while this opening's read is on its
 * way.
 */
const usePreferencesRead = (open: boolean, round: number) => {
  const core = useCore();
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    if (!open) {
      return nothing;
    }
    let left = false;
    const load = async () => {
      const read = await readPreferences(core);
      if (!left) {
        setAnswer({ round, attempt, read });
      }
    };
    void load();
    return () => {
      left = true;
    };
  }, [open, round, attempt, core]);
  const current =
    answer?.round === round && answer.attempt === attempt
      ? answer.read
      : undefined;
  return {
    read: current,
    readAgain: () => {
      setAttempt((count) => count + 1);
    },
  };
};

/** What the dialog changes, and Save keeps. */
interface Draft {
  show: string[];
  hide: string[];
  /** The connections Home reads: none but these. */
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
  const most = homePreferencesLimits.maxRulesPerList;
  const full = rules.length >= most;
  const input = (
    <InputGroupInput
      aria-label={title}
      maxLength={homePreferencesLimits.maxRuleLength}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) {
          return;
        }
        const rule = typed.trim();
        if (rule === "" || full) {
          return;
        }
        event.preventDefault();
        const known = rules.some(
          (each) => each.toLowerCase() === rule.toLowerCase()
        );
        if (!known) {
          onChange([...rules, rule]);
        }
        setTyped("");
      }}
      onValueChange={setTyped}
      placeholder={placeholder}
      readOnly={full}
      ref={field}
      value={typed}
    />
  );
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
        {full ? (
          // At its limit the field takes no more, and says why.
          <Tooltip>
            <TooltipTrigger asChild>{input}</TooltipTrigger>
            <TooltipContent>
              {t`${plural(most, { one: "You can keep # topic here. Remove it to add another.", other: "You can keep # topics here. Remove one to add another." })}`}
            </TooltipContent>
          </Tooltip>
        ) : (
          input
        )}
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

/** The dialog's inside, on its own draft from what this opening read. */
const PreferencesForm = ({
  read,
  onSaved,
  onClose,
}: {
  read: Read;
  onSaved: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const { preferences, version } = read.view;
  const [draft, setDraft] = useState<Draft>(() => ({
    show: [...preferences.focusRules],
    hide: [...preferences.muteRules],
    enabled: [...preferences.enabledConnectionIds],
  }));
  const save = async () => {
    const saved = await run(
      async (session) =>
        await session.home.setPreferences(
          {
            enabledConnectionIds: draft.enabled,
            focusRules: draft.show,
            muteRules: draft.hide,
          },
          version
        )
    );
    if (saved !== undefined) {
      onSaved();
    }
  };
  return (
    <>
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
            recommended={read.suites}
            sources={read.sources}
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
          onClick={() => {
            void save();
          }}
          size="sm"
          status={busy ? "loading" : "idle"}
          tooltip={busy ? t`Saving your Home preferences.` : undefined}
        >
          {t({ message: "Save", context: "applies Home's preferences" })}
        </Button>
      </DialogFooter>
    </>
  );
};

/** While this opening's read is on its way, or after it failed: one row, and Cancel. */
const NotReady = ({
  failed,
  again,
}: {
  failed: boolean;
  again: () => void;
}) => {
  const { t } = useLingui();
  const title = t`Home preferences`;
  return (
    <>
      <DialogBody>
        <ItemGroup aria-busy={!failed || undefined} aria-label={title}>
          {failed ? (
            <Item size="xs">
              <ItemContent style={styles.words}>
                <Text color="muted" size="sm" style={styles.line} truncate>
                  {t`This didn't load`}
                </Text>
              </ItemContent>
              <ItemActions>
                <Button onClick={again} size="xs" variant="ghost">
                  {t`Try again`}
                </Button>
              </ItemActions>
            </Item>
          ) : (
            <Item loading size="xs">
              <ItemMedia align="center" />
              <ItemContent>
                <ItemTitle />
              </ItemContent>
            </Item>
          )}
        </ItemGroup>
      </DialogBody>
      <DialogFooter>
        <DialogClose>{t`Cancel`}</DialogClose>
      </DialogFooter>
    </>
  );
};

/** Home's preferences, in a dialog over Home while the person has them open. */
export const HomePreferencesDialog = ({
  open,
  round,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  /** How often it was opened: each opening reads afresh and starts a fresh draft. */
  round: number;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) => {
  const { t } = useLingui();
  const { read, readAgain } = usePreferencesRead(open, round);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent style={styles.popup}>
        <DialogHeader>
          <DialogTitle>{t`Home preferences`}</DialogTitle>
        </DialogHeader>
        {read === undefined || read === "failed" ? (
          <NotReady again={readAgain} failed={read === "failed"} />
        ) : (
          <PreferencesForm
            key={round}
            onClose={() => {
              onOpenChange(false);
            }}
            onSaved={onSaved}
            read={read}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
