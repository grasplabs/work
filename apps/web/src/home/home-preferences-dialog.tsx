import type { CatalogEntry, ListedConnection } from "@grasp-os/shared/connect";
import {
  homePreferencesErrors,
  homePreferencesLimits,
  keptHomePreferencesVersionSchema,
  noHomePreferences,
} from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import { hasUnresolvedPlaceholders } from "@grasp-os/shared/home-skills";
import { oneLineText } from "@grasp-os/shared/members";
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
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { EyeIcon, EyeOffIcon, Icon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import type { Integration } from "../connections/integrations.ts";
import { suitesOf } from "../connections/personal-suite.ts";
import type { CoreConnection } from "../core-connection.ts";
import { ErrorText } from "../error-text.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { Why } from "../why-tooltip.tsx";
import { Part, Sources } from "./home-preferences-parts.tsx";
import type { HomeSourceConnection } from "./home-preferences-parts.tsx";
import { RulePills, ruleLooks } from "./home-rule-pills.tsx";

// Home's preferences, in a dialog over Home, on a draft that Save keeps
// and Cancel, Escape or the cross drop. Each opening reads what core keeps
// (`home.preferences`, with its version, and `home.choosable`), and Save
// names that version (`home.setPreferences`), so a window that read them
// before another saved is refused and keeps its draft; saved choices core
// can't read open empty, on the version core gives, so Save replaces them.
// While Save works the dialog stays open and its draft stays as sent.
// Four parts, a hairline between each, each a title and a short line:
// what Grasp looks for first and what it leaves out, each a field that
// adds a topic on Enter (its key at the field's end) and the topics as
// pills (Show me's in green by an eye, Don't show me's in red by a crossed
// eye), an optional reply signature, then the connections the person may choose, each on or off as core
// keeps it, or the work accounts suggested to a person who uses none.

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
  // Why a save was refused: under the scrolling parts, over the actions,
  // where it shows however far the parts are scrolled.
  problem: {
    flexShrink: 0,
    marginBlockStart: space["4"],
    paddingInline: space["6"],
  },
  words: { flexBasis: 0 },
  line: { display: "block" },
});

/** What an opening read: the choices kept, the connections to choose from, and what to suggest. */
interface Read {
  view: HomePreferencesView;
  /** The saved choices couldn't be read: `view` is none, on the version kept. */
  unreadable: boolean;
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
        // No provider known, no brand: a name never picks a mark.
        id: connection?.provider ?? "",
        name,
        logo: app?.logo ?? null,
        account,
      },
    };
  });
};

/**
 * The choices core keeps, and whether they could be read: ones it can't
 * read come as none, on the version it gives for a save to replace them.
 */
const keptOrUnreadable = async (
  read: () => Promise<HomePreferencesView>
): Promise<{ view: HomePreferencesView; unreadable: boolean }> => {
  try {
    return { view: await read(), unreadable: false };
  } catch (error) {
    if (
      homePreferencesErrors.codeOf(error) === "home.preferences_unreadable" &&
      typeof error === "object" &&
      error !== null &&
      "details" in error &&
      typeof error.details === "object" &&
      error.details !== null &&
      "version" in error.details
    ) {
      const version = keptHomePreferencesVersionSchema.safeParse(
        error.details.version
      );
      if (version.success) {
        return {
          view: { preferences: noHomePreferences, version: version.data },
          unreadable: true,
        };
      }
    }
    throw error;
  }
};

/**
 * The choices kept and the connections to choose from, or that they
 * didn't load. The catalog and the person's connections only mark the
 * rows and suggest work accounts: without them the rows go unmarked.
 */
const readPreferences = async (
  core: CoreConnection
): Promise<Read | "failed"> => {
  const [kept, choosable, listed, catalog] = await Promise.all([
    loadFromCore(
      core,
      async (session) =>
        await keptOrUnreadable(async () => await session.home.preferences())
    ),
    loadFromCore(core, async (session) => await session.home.choosable()),
    loadFromCore(core, async (session) => await session.connections.list()),
    loadFromCore(core, async (session) => await session.connections.catalog()),
  ]);
  if (kept.state !== "ready" || choosable.state !== "ready") {
    return "failed";
  }
  const entries = catalog.state === "ready" ? catalog.data.entries : [];
  return {
    ...kept.data,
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
 * the person asks again: `undefined` while this opening's first read is
 * on its way; `retrying` while a read that failed is asked again.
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
  const ours = answer?.round === round ? answer : undefined;
  // A failed read stays shown while it is asked again, its button working.
  const retrying = ours?.read === "failed" && ours.attempt !== attempt;
  return {
    read: ours?.attempt === attempt || retrying ? ours?.read : undefined,
    retrying,
    readAgain: () => {
      setAttempt((count) => count + 1);
    },
  };
};

/** What the dialog changes, and Save keeps. */
interface Draft {
  signature: string;
  appendClientSignature: boolean;
  show: string[];
  hide: string[];
  /** The connections Home reads: none but these. */
  enabled: string[];
}

/**
 * A topic as typed or pasted, on one line as core keeps it
 * (`oneLineText`): a tab or a line or paragraph break is a space, each
 * character no line holds (a control, a bidi control, a tag) goes, and
 * it is cut, at a whole character, to the length core takes.
 */
const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const topicOf = (typed: string): string => {
  const kept = Array.from(
    characters.segment(typed.replaceAll(/[\t\u2028\u2029]+/gu, " ")),
    ({ segment }) => segment
  ).filter((each) => oneLineText.test(each));
  let topic = "";
  for (const { segment } of characters.segment(kept.join("").trim())) {
    if (topic.length + segment.length > homePreferencesLimits.maxRuleLength) {
      break;
    }
    topic += segment;
  }
  return topic.trimEnd();
};

/** Topics in one list: the field that adds one, then each as a pill with its cross. */
const Topics = ({
  rules,
  list,
  title,
  line,
  placeholder,
  locked,
  savingText,
  first = false,
  onChange,
}: {
  rules: readonly string[];
  list: "show" | "hide";
  title: string;
  line: string;
  placeholder: string;
  /** While Save works: nothing changes. */
  locked: boolean;
  /** Why nothing changes while Save works. */
  savingText: string;
  /** The form's first part: the keyboard starts here. */
  first?: boolean;
  onChange: (rules: string[]) => void;
}) => {
  const [typed, setTyped] = useState("");
  const { t } = useLingui();
  const field = useRef<HTMLInputElement>(null);
  const pills = useRef<HTMLDivElement>(null);
  const look = ruleLooks[list];
  const most = homePreferencesLimits.maxRulesPerList;
  const full = rules.length >= most;
  // Why the field takes no more topics, while it is full.
  const limit = full ? t`Remove a topic to add one.` : undefined;
  // The keyboard starts in the first field as the form comes, or on its
  // first pill's cross while the field takes no more.
  // Only as the form comes: not each time the list fills.
  const started = useRef(false);
  useEffect(() => {
    if (!first || started.current) {
      return;
    }
    started.current = true;
    const start = full
      ? pills.current?.querySelector<HTMLElement>("button")
      : field.current;
    start?.focus();
  }, [first, full]);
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
        {/* One field whether or not it is full, so it keeps focus as it fills. */}
        {/* While Save works, that says why; else that the field is full. */}
        <Why why={locked ? savingText : limit}>
          <InputGroupInput
            aria-label={title}
            maxLength={homePreferencesLimits.maxRuleLength}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) {
                return;
              }
              if (full || locked) {
                return;
              }
              event.preventDefault();
              const rule = topicOf(typed);
              if (rule === "") {
                // Nothing a topic holds: the field clears.
                setTyped("");
                return;
              }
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
            readOnly={full || locked}
            ref={field}
            type="text"
            value={typed}
          />
        </Why>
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
        locked={locked}
        why={savingText}
        onRemove={(rule) => {
          onChange(rules.filter((each) => each !== rule));
          // The pill goes: the keyboard goes back to the field.
          field.current?.focus();
        }}
        ref={pills}
        rules={rules}
      />
    </Part>
  );
};

/** The dialog's inside, on its own draft from what this opening read. */
const PreferencesForm = ({
  read,
  onSaving,
  onSaved,
  onClose,
}: {
  read: Read;
  /** Save started or ended: the dialog stays open meanwhile. */
  onSaving: (saving: boolean) => void;
  onSaved: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  // One line for every control that waits while Save works.
  const savingText = t`Saving your preferences…`;
  const { preferences, version } = read.view;
  const [draft, setDraft] = useState<Draft>(() => {
    // Only a connection with a switch here is chosen: one the person can
    // no longer use since core read the choices is not sent.
    const shown = new Set(read.sources.map(({ id }) => id));
    return {
      signature: preferences.signature?.text ?? "",
      appendClientSignature:
        preferences.signature?.appendClientSignature ?? true,
      show: [...preferences.focusRules],
      hide: [...preferences.muteRules],
      enabled: preferences.enabledConnectionIds.filter((id) => shown.has(id)),
    };
  });
  const signature = draft.signature.trim();
  const incomplete = hasUnresolvedPlaceholders(signature);
  const signatureTitle = t`Email signature`;
  const byDefault = t`Add to replies by default`;
  const save = async () => {
    onSaving(true);
    const saved = await run(
      async (session) =>
        await session.home.setPreferences(
          {
            enabledConnectionIds: draft.enabled,
            focusRules: draft.show,
            muteRules: draft.hide,
            ...(signature === ""
              ? {}
              : {
                  signature: {
                    text: signature,
                    appendClientSignature: draft.appendClientSignature,
                  },
                }),
          },
          version
        )
    );
    onSaving(false);
    if (saved !== undefined) {
      onSaved();
    }
  };
  return (
    <>
      <DialogBody>
        {read.unreadable ? (
          <Text color="muted" size="sm">
            {t`Saved choices couldn't be read. Choose again.`}
          </Text>
        ) : null}
        <div {...stylex.props(styles.parts)}>
          <Topics
            first
            line={t`Grasp looks for these first.`}
            list="show"
            locked={busy}
            savingText={savingText}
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
            locked={busy}
            savingText={savingText}
            onChange={(hide) => {
              setDraft((was) => ({ ...was, hide }));
            }}
            placeholder={t`e.g. recruiting reminders`}
            rules={draft.hide}
            title={t`Don't show me`}
          />
          <Separator decorative />
          <Part
            title={signatureTitle}
            line={t`You can change whether to include your signature for each reply.`}
          >
            <Textarea
              aria-label={signatureTitle}
              disabled={busy}
              maxLength={homePreferencesLimits.maxSignatureLength}
              value={draft.signature}
              onValueChange={(text) => {
                setDraft((was) => ({ ...was, signature: text }));
              }}
              aria-invalid={incomplete}
            />
            {incomplete ? (
              <ErrorText>{t`Fill in the details in brackets before saving your signature.`}</ErrorText>
            ) : null}
            {signature === "" ? null : (
              <Item size="xs">
                <ItemContent>
                  <Text size="sm">{byDefault}</Text>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={byDefault}
                    checked={draft.appendClientSignature}
                    readOnly={busy}
                    onCheckedChange={(appendClientSignature) => {
                      setDraft((was) => ({ ...was, appendClientSignature }));
                    }}
                  />
                </ItemActions>
              </Item>
            )}
          </Part>
          <Separator decorative />
          <Sources
            enabled={draft.enabled}
            locked={busy}
            savingText={savingText}
            onChange={(enabled) => {
              setDraft((was) => ({ ...was, enabled }));
            }}
            onClose={onClose}
            recommended={read.suites}
            sources={read.sources}
          />
        </div>
      </DialogBody>
      {failure === undefined ? null : (
        <div {...stylex.props(styles.problem)}>
          <ErrorText>{failure}</ErrorText>
        </div>
      )}
      <DialogFooter>
        <Why why={busy ? savingText : undefined}>
          <DialogClose asChild>
            <Button
              disabled={busy}
              focusableWhenDisabled
              size="sm"
              tooltip={false}
              variant="outline"
            >
              {t`Cancel`}
            </Button>
          </DialogClose>
        </Why>
        <Why why={busy ? savingText : undefined}>
          <Button
            disabled={incomplete}
            onClick={() => {
              void save();
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
            tooltip={false}
          >
            {t({ message: "Save", context: "applies Home's preferences" })}
          </Button>
        </Why>
      </DialogFooter>
    </>
  );
};

/** While this opening's read is on its way, or after it failed: one row, and Cancel. */
const NotReady = ({
  failed,
  retrying,
  again,
}: {
  failed: boolean;
  /** The failed read is being asked again: its button waits, keeping focus. */
  retrying: boolean;
  again: () => void;
}) => {
  const { t } = useLingui();
  const title = t`Home preferences`;
  const button = useRef<HTMLButtonElement>(null);
  // The keyboard goes to Try again as the read fails.
  useEffect(() => {
    if (failed) {
      button.current?.focus();
    }
  }, [failed]);
  return (
    <>
      <DialogBody>
        <ItemGroup
          aria-busy={!failed || retrying || undefined}
          aria-label={title}
        >
          {failed ? (
            <Item size="xs">
              <ItemContent style={styles.words}>
                <Text color="muted" size="sm" style={styles.line} truncate>
                  {t`This didn't load`}
                </Text>
              </ItemContent>
              <ItemActions>
                <Why why={retrying ? t`Trying again…` : undefined}>
                  <Button
                    onClick={again}
                    ref={button}
                    size="xs"
                    status={retrying ? "loading" : "idle"}
                    tooltip={false}
                    variant="ghost"
                  >
                    {t`Try again`}
                  </Button>
                </Why>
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
  /** What this opening chose was saved. */
  onSaved: () => void;
}) => {
  const { t } = useLingui();
  const { read, retrying, readAgain } = usePreferencesRead(open, round);
  const [saving, setSaving] = useState(false);
  // Nothing closes the dialog while Save works: not Escape, the shade, the
  // cross, Cancel, nor a link out of it.
  const change = (next: boolean) => {
    if (next || !saving) {
      onOpenChange(next);
    }
  };
  return (
    <Dialog
      dismissible={!saving}
      onOpenChange={(next, details) => {
        if (!next && saving) {
          details.cancel();
          return;
        }
        change(next);
      }}
      open={open}
    >
      {/* While Save works there is no cross: nothing closes it. */}
      <DialogContent showCloseButton={!saving} style={styles.popup}>
        <DialogHeader>
          <DialogTitle>{t`Home preferences`}</DialogTitle>
        </DialogHeader>
        {read === undefined || read === "failed" ? (
          <NotReady
            again={readAgain}
            failed={read === "failed"}
            retrying={retrying}
          />
        ) : (
          <PreferencesForm
            key={round}
            onClose={() => {
              change(false);
            }}
            onSaved={onSaved}
            onSaving={setSaving}
            read={read}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};
