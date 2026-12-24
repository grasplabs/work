import { parseCompatibleModelRef } from "@grasp-os/shared/ai-providers";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelEfforts,
} from "@grasp-os/shared/models";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Kbd } from "@grasp-os/ui/components/kbd";
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputBanner,
  PromptInputBody,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputMenuChip,
  PromptInputNote,
  PromptInputSpeechButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import type { PromptInputSpeechButtonProps } from "@grasp-os/ui/components/prompt-input";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ChevronDownIcon,
  fileMark,
  Icon,
  ListChecksIcon,
  MessageSquareIcon,
  SparklesIcon,
  UsersIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { msg, select } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useShortcutHint } from "@ui-sdk/react/shortcuts";
import { createTokenInputController } from "@ui-sdk/react/token-input";
import type { TokenInputController } from "@ui-sdk/react/token-input";
import { createTriggerMenuController } from "@ui-sdk/react/trigger-menu";
import type { TriggerMenuController } from "@ui-sdk/react/trigger-menu";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import { makerMark } from "../frame/brands.ts";
import { useNarrow } from "../onboarding/use-narrow.ts";
import { useAdmin } from "../use-admin.ts";
import { loadVoiceHill } from "../voice/voice-hill-load.ts";
import { AskOfferActions, AskOfferWords } from "./ask-offer.tsx";
import type { AskOffer } from "./ask-offer.tsx";
import { askedWords, fileMediaType, TrayFiles } from "./chat-files.tsx";
import type { CardFile } from "./chat-files.tsx";
import { promptStatusOf } from "./chat-states.ts";
import type { AnswerUnderWay, PromptStatus } from "./chat-states.ts";
import { useOwnComposerLight } from "./composer-light.ts";
import { ConnectAiProvider } from "./connect-ai-provider.tsx";
import { useDictation } from "./dictation.ts";
import type { StopNote } from "./dictation.ts";
import { MentionPanel } from "./mention-panel.tsx";
import {
  boxCodec,
  draftOf,
  wordsOf,
  mentionsOf,
  textOf,
  valueFor,
} from "./mentions.tsx";
import type { BoxMention, BoxValue } from "./mentions.tsx";
import { isEffort } from "./model-choice.ts";
import { RetryModels } from "./models-unavailable.tsx";
import { NoProviderBox } from "./no-provider-box.tsx";
import type { PendingFile } from "./pending-question.ts";
import { quoteOf, withQuote } from "./quote.ts";
import { QuotedInBox } from "./quoted.tsx";

// Where a question is written, on Damsko's PromptInput: a capsule, one
// 48px row, that opens into a card once the words take more than their
// line (or Shift+Enter), and closes to the row again once they fit. At its
// start the + menu (files or photos, also pasted or dropped; a mention); at
// its end the model that answers, by its short name, quiet, whose menu
// lists the models, each that thinks with how hard in a submenu beside it;
// then the microphone, a quiet round button that dictates (dictation.ts),
// there in every state, out of use with why where the box can't; then one
// circle: Send, pale green while nothing is typed or attached and full green
// once something is, Stop while Grasp answers (its status from the chat:
// chat-states.ts), and what the page adds. Each keeps its place whatever
// the state: nothing at the end moves. While a dictation runs, Damsko's bar
// takes the row, its microphone (mute) where the microphone stood and Done
// in the circle's place. Docked beside a page the words have the width to
// themselves and the controls a row under them, all together at its start,
// with Send alone at its end. While
// Grasp answers the box still takes a question, which core queues for it
// (`ChatsApi.send`): once something is typed or attached, Send takes
// Stop's place and sends it; stopping waits until the box is empty again,
// as no key stops an answer. On a phone the model shows only once something is typed, so
// the placeholder keeps its room, as on #2503. `/` invokes skills and `@` adds
// context, each from a panel that rises out of the box (mention-panel.tsx). The text is the page's (use-ask.ts):
// the box follows it, and tells it each change. Files are the page's too:
// whatever is picked, pasted or dropped is handed to it, which checks each
// (a kind it doesn't take is said under the box) and inserts each accepted file at the
// caret. Only files without a position appear in the tray over the capsule.
// While the organization has no AI provider, the box is one quiet line that
// says so, the way to connect one for whoever can (no-provider-box.tsx). A maker's mark is the product's own only
// for an AI provider whose id is exactly one it has a mark for
// (frame/brands.ts), else Damsko's first letter.

// At the minimum width a translated mode name and a model name compete for the same space.
// Keep the full accessible name, and show the maker's mark beside the menu chevron.
const TIGHT_DOCK = "@container app-shell-panels (width < 23rem)";
// In one row, a box too narrow for the model's name beside its words (on a phone, in the floating
// chat): the name folds to its maker's mark, so the words keep their room. Damsko names the container.
const NARROW_ROW = "@container prompt-input-row (width < 26rem)";
// The same with the mode, or the way back to the questions, in the row too.
const NARROW_FULL_ROW = "@container prompt-input-row (width < 32rem)";

const styles = stylex.create({
  unfoldedMark: { display: "none" },
  dockMark: { display: { default: "none", [TIGHT_DOCK]: "inline-flex" } },
  dockName: { display: { default: null, [TIGHT_DOCK]: "none" } },
  rowMark: { display: { default: "none", [NARROW_ROW]: "inline-flex" } },
  rowName: {
    display: { default: null, [NARROW_ROW]: "none" },
    maxWidth: "10rem",
  },
  fullRowMark: {
    display: { default: "none", [NARROW_FULL_ROW]: "inline-flex" },
  },
  fullRowName: {
    display: { default: null, [NARROW_FULL_ROW]: "none" },
    maxWidth: "10rem",
  },
  modeHint: {
    paddingInline: space["2"],
    paddingBlock: space["1"],
    fontSize: font.textXs,
    color: colors.mutedForeground,
  },
  modeLabel: { fontSize: font.textXs },
  chevron: { width: space["3"], height: space["3"] },
  // Docked, the tools take the room Send leaves, and the model's name is
  // what gives way in it.
  footerStart: { flexBasis: 0, flexGrow: 1 },
  modelChip: {
    flexBasis: 0,
    flexGrow: 1,
    maxWidth: "max-content",
    minWidth: 0,
  },
  // Send with nothing to send, in the green of the person's own bubble: the
  // names Damsko draws its pale blue with, for Send alone.
  send: {
    display: "contents",
    "--damsko-info-subtle": colors.bubbleTinted,
    "--damsko-info": colors.mintDeep,
  },
  modelName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  planIcon: { display: "inline-flex", color: colors.mint },
  // A thinking level: its name, and what it means on a quiet line under it.
  level: { display: "grid", gap: "1px" },
  levelWords: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
  },
});

/**
 * How the model's name folds to its mark: docked (`inFooter`) it has a row of
 * its own, and gives way only where more stands beside it (`crowded`); in one
 * row with the words always, and sooner beside more.
 */
const foldOf = (inFooter: boolean, crowded: boolean) => {
  if (inFooter) {
    return crowded
      ? { mark: styles.dockMark, name: styles.dockName }
      : { mark: styles.unfoldedMark, name: null };
  }
  return crowded
    ? { mark: styles.fullRowMark, name: styles.fullRowName }
    : { mark: styles.rowMark, name: styles.rowName };
};

/**
 * The longest question core takes (`questionSchema` in
 * apps/core/src/workspace.ts): the box stops there, so a longer one never
 * makes the round trip only to fail.
 */
const maxQuestionLength = 100_000;

/**
 * How a model is named wherever the app shows one: the last part of its ID,
 * with GPT in capitals as OpenAI writes it (`gpt-5.5` is GPT-5.5).
 */
export const modelName = (model: string): string => {
  const custom = parseCompatibleModelRef(model);
  const raw =
    custom === undefined
      ? (model.split("/").at(-1) ?? model)
      : custom.modelName;
  return raw.replace(/^gpt(?=-|$)/iu, "GPT");
};

/** A version's parts, as an ID writes them (`5`, `5.5`). */
const versionPart = /^\d+(?:\.\d+)*$/u;

/**
 * A model's short name, as the box shows it in its narrow row: its name
 * without the maker's own prefix, a release date or a tag, each word
 * capitalised and a version's parts joined by dots (`anthropic/claude-opus-5-5`
 * is Opus 5.5, `claude-sonnet-4-5-20250929` Sonnet 4.5); GPT as
 * `modelName` writes it (GPT-5.5).
 */
export const shortModelName = (model: string): string => {
  const name = modelName(model)
    .replace(/[@:].*$/u, "")
    .replace(/-(?:\d{8}|latest)$/u, "");
  if (name.startsWith("GPT")) {
    return name;
  }
  const words: string[] = [];
  for (const word of name.replace(/^claude-(?=.)/iu, "").split(/[-_\s]+/u)) {
    const last = words.at(-1);
    if (
      /^\d{1,2}$/u.test(word) &&
      last !== undefined &&
      versionPart.test(last)
    ) {
      words[words.length - 1] = `${last}.${word}`;
    } else if (/^[a-z]+$/iu.test(word)) {
      words.push(`${word.charAt(0).toUpperCase()}${word.slice(1)}`);
    } else if (word !== "") {
      words.push(word);
    }
  }
  return words.length === 0 ? name : words.join(" ");
};

const customEndpointLabel = (
  model: string,
  endpointLabels?: Readonly<Record<string, string>>
): string | undefined => {
  if (endpointLabels === undefined) {
    return undefined;
  }
  const parsed = parseCompatibleModelRef(model);
  if (
    parsed === undefined ||
    !Object.hasOwn(endpointLabels, parsed.endpointId)
  ) {
    return undefined;
  }
  return endpointLabels[parsed.endpointId];
};

/**
 * `model`'s name among `models`, as the box's picker and its trigger say
 * it: its short name where no other offered model shares it; else its name
 * with its tag kept (`llama:8b` beside `llama:70b`); else with its custom
 * endpoint label (`Llama 3.3 70b · Azure EU`); else its whole ID, so no
 * two of them ever read the same.
 */
export const shownModelName = (
  model: string,
  models: readonly string[],
  endpointLabels?: Readonly<Record<string, string>>
): string => {
  const sharing = (name: (each: string) => string): boolean =>
    models.some((each) => each !== model && name(each) === name(model));
  if (!sharing(shortModelName)) {
    return shortModelName(model);
  }
  if (!sharing(modelName)) {
    return modelName(model);
  }
  const shortWithEndpoint = (each: string): string => {
    const label = customEndpointLabel(each, endpointLabels);
    return label === undefined
      ? shortModelName(each)
      : `${shortModelName(each)} · ${label}`;
  };
  if (!sharing(shortWithEndpoint)) {
    return shortWithEndpoint(model);
  }
  const withEndpoint = (each: string): string => {
    const label = customEndpointLabel(each, endpointLabels);
    return label === undefined
      ? modelName(each)
      : `${modelName(each)} · ${label}`;
  };
  return sharing(withEndpoint) ? model : withEndpoint(model);
};

/** Who makes `model`: the first part of its ID (`anthropic/…`). */
const makerOf = (model: string): string => model.split("/")[0] ?? "";

/** How each effort is called, least first. */
const effortNames = {
  low: msg({ message: "Low", context: "thinking effort" }),
  medium: msg({ message: "Medium", context: "thinking effort" }),
  high: msg({ message: "High", context: "thinking effort" }),
  xhigh: msg({ message: "Extra high", context: "thinking effort" }),
  max: msg({ message: "Max", context: "thinking effort" }),
} as const;

/** What each effort means, on a quiet line under its name in a model's levels. */
const effortWords = {
  low: msg({ message: "Quickest answer", context: "thinking effort" }),
  medium: msg({
    message: "Balanced for most work",
    context: "thinking effort",
  }),
  high: msg({ message: "Thinks it through first", context: "thinking effort" }),
  xhigh: msg({ message: "Thinks longer, slower", context: "thinking effort" }),
  max: msg({ message: "Most thorough, slowest", context: "thinking effort" }),
} as const;

/** Where a model doesn't think. */
const noLevels: readonly ModelEffort[] = [];

/** The efforts `model` takes, least first: none for one that doesn't think. */
const levelsOf = (
  efforts: Readonly<Record<string, ModelEfforts>>,
  model: string
): readonly ModelEffort[] =>
  Object.hasOwn(efforts, model)
    ? (efforts[model]?.levels ?? noLevels)
    : noLevels;

/**
 * A model that thinks, in the Model menu: a click picks it as it is (its
 * effort carried over where it takes it, else its default), and hovering
 * it, a tap or the arrow toward it open how hard it thinks beside the menu,
 * on whichever side has room (to the left in the docked chat at the
 * window's edge), a level there picking the model at that level. The
 * chosen one says its level quietly at its end, by its check.
 */
const ThinkingModel = ({
  each,
  shown,
  chosen,
  effort,
  levels,
  onPick,
  onLevel,
}: {
  each: string;
  /** Its name in the menu (`shownModelName`). */
  shown: string;
  chosen: boolean;
  effort: ModelEffort | undefined;
  levels: readonly ModelEffort[];
  onPick: () => void;
  onLevel: (effort: ModelEffort) => void;
}) => {
  const { t } = useLingui();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        checked={chosen}
        detail={
          chosen && effort !== undefined ? t(effortNames[effort]) : undefined
        }
        icon={makerMark(makerOf(each))}
        onSelect={onPick}
      >
        {shown}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          onValueChange={(next) => {
            if (isEffort(next) && levels.includes(next)) {
              onLevel(next);
            }
          }}
          value={chosen ? (effort ?? null) : null}
        >
          <DropdownMenuLabel>{t`How hard it thinks`}</DropdownMenuLabel>
          {levels.map((level) => (
            <DropdownMenuRadioItem
              closeOnSelect
              key={level}
              label={t(effortNames[level])}
              value={level}
            >
              <span {...stylex.props(styles.level)}>
                <span>{t(effortNames[level])}</span>
                <span {...stylex.props(styles.levelWords)}>
                  {t(effortWords[level])}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
};

const ModelMenuItems = ({
  items,
  allModels,
  endpointLabels,
  groupCredential,
  activeModel,
  activeCredential,
  efforts,
  effort,
  onPick,
  onLevel,
}: {
  items: readonly string[];
  allModels: readonly string[];
  endpointLabels?: Readonly<Record<string, string>> | undefined;
  groupCredential: ChatQuestionCredential | undefined;
  activeModel: string;
  activeCredential: ChatQuestionCredential | undefined;
  efforts: Readonly<Record<string, ModelEfforts>>;
  effort: ModelEffort | undefined;
  onPick: (
    model: string,
    credential: ChatQuestionCredential | undefined
  ) => void;
  onLevel:
    | ((
        model: string,
        effort: ModelEffort,
        credential?: ChatQuestionCredential
      ) => void)
    | undefined;
}) =>
  items.map((each) => {
    const itemValue =
      groupCredential === undefined ? each : `${groupCredential}:${each}`;
    const chosen =
      each === activeModel &&
      (groupCredential === undefined || groupCredential === activeCredential);
    const shown = shownModelName(each, allModels, endpointLabels);
    const levels = levelsOf(efforts, each);
    if (levels.length > 0 && onLevel !== undefined) {
      return (
        <ThinkingModel
          chosen={chosen}
          each={each}
          effort={effort}
          key={itemValue}
          levels={levels}
          shown={shown}
          onLevel={(level) => {
            onLevel(each, level, groupCredential);
          }}
          onPick={() => {
            onPick(each, groupCredential);
          }}
        />
      );
    }
    return (
      <DropdownMenuRadioItem
        closeOnSelect
        icon={makerMark(makerOf(each))}
        key={itemValue}
        label={shown}
        value={itemValue}
      >
        {shown}
      </DropdownMenuRadioItem>
    );
  });

/**
 * Which model answers the next question, and how hard it thinks first: a
 * quiet trigger with the model's short name, whose menu lists the models,
 * each with its maker's mark; one that thinks opens its levels beside it
 * (`ThinkingModel`), one that doesn't is a plain choice. When both Personal
 * AI and Organization AI models are available, renders two clear sections so
 * the user can switch per message without ambiguity.
 */
const ModelPicker = ({
  inFooter,
  crowded,
  models,
  personalModels,
  organizationModels,
  endpointLabels,
  model,
  credential,
  onModel,
  efforts,
  effort,
  onEffort,
}: {
  inFooter: boolean;
  /** More stands beside it: the mode, or the way back to the questions. */
  crowded: boolean;
  models: readonly string[];
  personalModels?: readonly string[] | undefined;
  organizationModels?: readonly string[] | undefined;
  endpointLabels?: Readonly<Record<string, string>> | undefined;
  model: string;
  credential?: ChatQuestionCredential | undefined;
  onModel: (model: string, credential?: ChatQuestionCredential) => void;
  efforts: Readonly<Record<string, ModelEfforts>>;
  effort: ModelEffort | undefined;
  onEffort:
    | ((
        model: string,
        effort: ModelEffort,
        credential?: ChatQuestionCredential
      ) => void)
    | undefined;
}) => {
  const { t } = useLingui();
  // Held here, as a model that thinks is picked from its submenu's trigger,
  // which closes nothing itself.
  const [open, setOpen] = useState(false);
  const personal = personalModels ?? [];
  const organization = organizationModels ?? [];
  const grouped = personal.length > 0 && organization.length > 0;
  const allModels = grouped
    ? [...new Set([...personal, ...organization])]
    : models;
  const activeCredential: ChatQuestionCredential | undefined = grouped
    ? (credential ?? "personal")
    : undefined;
  const shown = shownModelName(model, allModels, endpointLabels);
  const fold = foldOf(inFooter, crowded);
  const handlePick = (
    pickedModel: string,
    pickedCredential: ChatQuestionCredential | undefined
  ): void => {
    onModel(pickedModel, pickedCredential);
    setOpen(false);
  };
  let name = shown;
  let triggerText = shown;
  if (activeCredential === "personal") {
    name = t`${shown} (My AI)`;
    triggerText = t`${shown} · My AI`;
  } else if (activeCredential === "organization") {
    name = t`${shown} (Workspace AI)`;
    triggerText = t`${shown} · Workspace`;
  }
  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <PromptInputMenuChip
        style={inFooter ? styles.modelChip : undefined}
        aria-label={
          effort !== undefined && levelsOf(efforts, model).length > 0
            ? t`Model: ${name}, thinking ${select(effort, {
                low: "low",
                medium: "medium",
                high: "high",
                xhigh: "extra high",
                other: "max",
              })}. Change model or thinking`
            : t`Model: ${name}. Change model`
        }
      >
        <span {...stylex.props(fold.mark)}>
          <Icon icon={makerMark(makerOf(model)) ?? SparklesIcon} />
        </span>
        <span {...stylex.props(styles.modelName, fold.name)}>
          {triggerText}
        </span>
      </PromptInputMenuChip>
      <DropdownMenuContent align="end" side="top">
        {grouped ? (
          <>
            <DropdownMenuRadioGroup
              onValueChange={(next) => {
                onModel(next.slice("personal:".length), "personal");
              }}
              value={
                activeCredential === "personal" ? `personal:${model}` : null
              }
            >
              <DropdownMenuLabel>{t`My AI`}</DropdownMenuLabel>
              <ModelMenuItems
                activeCredential={activeCredential}
                activeModel={model}
                allModels={allModels}
                effort={effort}
                efforts={efforts}
                endpointLabels={endpointLabels}
                groupCredential="personal"
                items={personal}
                onLevel={onEffort}
                onPick={handlePick}
              />
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              onValueChange={(next) => {
                onModel(next.slice("organization:".length), "organization");
              }}
              value={
                activeCredential === "organization"
                  ? `organization:${model}`
                  : null
              }
            >
              <DropdownMenuLabel>{t`Workspace AI`}</DropdownMenuLabel>
              <ModelMenuItems
                activeCredential={activeCredential}
                activeModel={model}
                allModels={allModels}
                effort={effort}
                efforts={efforts}
                endpointLabels={endpointLabels}
                groupCredential="organization"
                items={organization}
                onLevel={onEffort}
                onPick={handlePick}
              />
            </DropdownMenuRadioGroup>
          </>
        ) : (
          <DropdownMenuRadioGroup
            onValueChange={(next) => {
              onModel(next);
            }}
            value={model}
          >
            <DropdownMenuLabel>{t`Models`}</DropdownMenuLabel>
            <ModelMenuItems
              activeCredential={undefined}
              activeModel={model}
              allModels={allModels}
              effort={effort}
              efforts={efforts}
              endpointLabels={endpointLabels}
              groupCredential={undefined}
              items={models}
              onLevel={onEffort}
              onPick={handlePick}
            />
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * Puts the caret at the end of the words and starts a mention there, as
 * typing `@` does: after a space, where words come before it.
 */
const startMention = (
  controller: TokenInputController,
  menu: TriggerMenuController,
  text: string
) => {
  controller.focus({ at: "end" });
  // In one edit: the box's text is the page's, which hands back one at a time.
  controller.insert(text === "" || /\s$/u.test(text) ? "@" : " @");
  void menu.open({ trigger: "@" });
};

/** Starts a mention from the + menu, where the box mentions. */
const mentionFrom = (
  mentioning: boolean,
  controller: TokenInputController,
  menu: TriggerMenuController,
  text: string
) =>
  mentioning
    ? () => {
        startMention(controller, menu, text);
      }
    : undefined;

/**
 * The + menu: files or photos, and a mention; each where the box offers
 * it. A mention takes the focus to the words, so the menu gives it back to
 * nothing as it closes.
 */
const AddMenu = ({
  attaches,
  onMention,
}: {
  attaches: boolean;
  onMention: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [handedOn, setHandedOn] = useState(false);
  return (
    <PromptInputActionMenu
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setHandedOn(false);
        }
      }}
      open={open}
    >
      <PromptInputActionMenuTrigger aria-label={t`Add`} />
      <PromptInputActionMenuContent finalFocus={handedOn ? "none" : "trigger"}>
        {attaches ? (
          <PromptInputActionAddAttachments>
            {t`Add files or photos`}
          </PromptInputActionAddAttachments>
        ) : null}
        {onMention === undefined ? null : (
          <DropdownMenuItem
            icon={UsersIcon}
            onSelect={() => {
              setHandedOn(true);
              onMention();
            }}
          >
            {t`Add a mention`}
          </DropdownMenuItem>
        )}
      </PromptInputActionMenuContent>
    </PromptInputActionMenu>
  );
};

/** Plan mode in the box (app-plan.ts): whether it is on, and turning it on or off. */
export interface BoxPlan {
  on: boolean;
  /** Whether it can't be turned on or off now. */
  disabled: boolean;
  onToggle: () => void;
}

/** Editable fields keep their own paste and text-entry shortcuts. */
const typedIn =
  "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]";

/** A paste or shortcut is not for the box under an open layer. */
const overPage =
  ":is([role=dialog], [role=alertdialog], [role=menu], [role=listbox]):not([hidden], [inert])";

/** Choose how Grasp works on the App, including while typing a question. */
const ModeMenu = ({ plan, disabled }: { plan: BoxPlan; disabled: boolean }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { text: shortcut, ariaKeyshortcuts } = useShortcutHint("alt+p");
  const build = t({ message: "Build", context: "change the app directly" });
  const planLabel = t({
    message: "Plan",
    context: "what Grasp will build, before it builds it",
  });
  const mode = plan.on ? "plan" : "build";
  const switchMode = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.code === "KeyP" &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.repeat &&
      !event.isComposing &&
      !event.defaultPrevented &&
      (open || document.querySelector(overPage) === null)
    ) {
      // Option+P types π on macOS. Only this box takes it from a text field.
      const { target } = event;
      if (
        target instanceof Element &&
        target.closest(typedIn) !== null &&
        trigger.current?.form?.contains(target) !== true
      ) {
        return;
      }
      event.preventDefault();
      setOpen(false);
      plan.onToggle();
    }
  });
  useEffect(() => {
    if (!disabled) {
      document.addEventListener("keydown", switchMode);
    }
    return () => {
      document.removeEventListener("keydown", switchMode);
    };
  }, [disabled]);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Toggle
          ref={trigger}
          pressed={plan.on}
          disabled={disabled}
          aria-keyshortcuts={ariaKeyshortcuts}
        >
          {plan.on ? (
            <span {...stylex.props(styles.planIcon)}>
              <Icon icon={ListChecksIcon} />
            </span>
          ) : (
            <Icon icon={WrenchIcon} />
          )}
          <span {...stylex.props(styles.modeLabel)}>
            {plan.on ? planLabel : build}
          </span>
          <Icon icon={ChevronDownIcon} style={styles.chevron} />
        </Toggle>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top">
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(next) => {
            if (!disabled && next !== mode) {
              plan.onToggle();
            }
          }}
        >
          <DropdownMenuRadioItem
            closeOnSelect
            icon={WrenchIcon}
            label={build}
            value="build"
          >
            <span {...stylex.props(styles.level)}>
              <span>{build}</span>
              <span
                {...stylex.props(styles.levelWords)}
              >{t`Make changes directly`}</span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            closeOnSelect
            icon={ListChecksIcon}
            label={planLabel}
            value="plan"
          >
            <span {...stylex.props(styles.level)}>
              <span>{planLabel}</span>
              <span
                {...stylex.props(styles.levelWords)}
              >{t`Write a plan before changing the app`}</span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <div {...stylex.props(styles.modeHint)}>
          <Trans>
            Switch modes with <Kbd>{shortcut}</Kbd>
          </Trans>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * The microphone, between what answers and Send: it dictates (`speech`),
 * or, where the box can't, is out of use and says why (`unavailable`).
 */
const Microphone = ({
  speech,
  unavailable,
}: {
  speech: PromptInputSpeechButtonProps | undefined;
  unavailable: string | undefined;
}) => {
  const { t } = useLingui();
  return speech === undefined ? (
    // Never listening: the same button as before, whose own state a press may have left on.
    <PromptInputSpeechButton disabled listening={false} tooltip={unavailable} />
  ) : (
    <PromptInputSpeechButton {...speech} tooltip={t`Dictate`} />
  );
};

/**
 * The capsule's tools: at the start the + menu; at the end what answers,
 * the microphone, then Send (or Stop) and what the page adds. In one row
 * the text stands between the two; on a phone what answers shows only
 * once something is typed, as #2503's bar has it. In a row of their own
 * under the text, what answers and the microphone follow the + menu, and
 * the end is Send's.
 */
const BoxTools = ({
  before,
  attaches,
  onMention,
  plan,
  modeDisabled,
  compact,
  typed,
  answerer,
  speech,
  unavailable,
  stop,
  status,
  children,
}: {
  /** First at the end: what the page adds before what answers. */
  before: ReactNode;
  attaches: boolean;
  /** Starts a mention, where the box mentions. */
  onMention: (() => void) | undefined;
  /** Plan mode, in an App's chat. */
  plan: BoxPlan | undefined;
  modeDisabled: boolean;
  compact: boolean;
  /** Something is typed: in one row on a phone, what answers shows only then. */
  typed: boolean;
  answerer: ReactNode;
  speech: PromptInputSpeechButtonProps | undefined;
  /** Why the box can't dictate now. */
  unavailable: string | undefined;
  stop: (() => void) | undefined;
  /**
   * While Grasp answers, typing words or inserting an inline file replaces
   * Stop with Send so the next question can be queued.
   */
  status: PromptStatus;
  children: ReactNode;
}) => {
  // In one row on a phone, what answers folds away at rest, so the
  // placeholder keeps its room, as #2503's row does.
  const phone = useNarrow();
  const folded = compact && phone && !typed;
  const microphone = <Microphone speech={speech} unavailable={unavailable} />;
  return (
    <>
      <PromptInputTools
        style={
          !compact && before === undefined ? styles.footerStart : undefined
        }
      >
        {attaches || onMention !== undefined ? (
          <AddMenu attaches={attaches} onMention={onMention} />
        ) : null}
        {plan === undefined ? null : (
          <ModeMenu plan={plan} disabled={modeDisabled || plan.disabled} />
        )}
        {compact ? null : answerer}
        {compact ? null : microphone}
      </PromptInputTools>
      <PromptInputTools align="end">
        {before}
        {compact && !folded ? answerer : null}
        {compact ? microphone : null}
        <span {...stylex.props(styles.send)}>
          <PromptInputSubmit
            status={status}
            {...(stop === undefined ? {} : { onStop: stop })}
          />
        </span>
        {children}
      </PromptInputTools>
    </>
  );
};

/** What the box shows of the model: the Model selector, when it has one to pick. */
interface ModelShown {
  models: readonly string[] | undefined;
  model: string | undefined;
  onModel:
    | ((model: string, credential?: ChatQuestionCredential) => void)
    | undefined;
  efforts: Readonly<Record<string, ModelEfforts>>;
  onEffort:
    | ((
        model: string,
        effort: ModelEffort,
        credential?: ChatQuestionCredential
      ) => void)
    | undefined;
}

/** Whether the box shows the Model selector: models offered, one picked, and a way to pick. */
const showsModelPicker = ({ models, model, onModel }: ModelShown): boolean =>
  models !== undefined &&
  models.length > 0 &&
  model !== undefined &&
  onModel !== undefined;

/** Whether the box shows how hard the model thinks, in its Model selector. */
export const showsThinking = (shown: ModelShown): boolean =>
  showsModelPicker(shown) &&
  shown.model !== undefined &&
  levelsOf(shown.efforts, shown.model).length > 0 &&
  shown.onEffort !== undefined;

/** The model to answer with, to pick. */
const modelPicker = ({
  inFooter,
  plan,
  before,
  models,
  personalModels,
  organizationModels,
  endpointLabels,
  model,
  credential,
  onModel,
  efforts,
  effort,
  onEffort,
}: {
  inFooter: boolean;
  plan: BoxPlan | undefined;
  /** What the page puts in the row too. */
  before: ReactNode;
  models: readonly string[];
  personalModels?: readonly string[] | undefined;
  organizationModels?: readonly string[] | undefined;
  endpointLabels?: Readonly<Record<string, string>> | undefined;
  model: string | undefined;
  credential?: ChatQuestionCredential | undefined;
  onModel:
    | ((model: string, credential?: ChatQuestionCredential) => void)
    | undefined;
  efforts: Readonly<Record<string, ModelEfforts>>;
  effort: ModelEffort | undefined;
  onEffort:
    | ((
        model: string,
        effort: ModelEffort,
        credential?: ChatQuestionCredential
      ) => void)
    | undefined;
}) =>
  showsModelPicker({ models, model, onModel, efforts, onEffort }) &&
  model !== undefined &&
  onModel !== undefined ? (
    <ModelPicker
      inFooter={inFooter}
      credential={credential}
      crowded={plan !== undefined || before !== undefined}
      effort={effort}
      efforts={efforts}
      endpointLabels={endpointLabels}
      model={model}
      models={models}
      onEffort={onEffort}
      onModel={onModel}
      organizationModels={organizationModels}
      personalModels={personalModels}
    />
  ) : null;

/**
 * What the question is about, on the tray over the box (subject-bar.tsx):
 * the kind's mark (none where the line has its own), the line, and what
 * else at its end ("+N").
 */
export interface SubjectBar {
  /** Whether it says what the chat is about or is told of: shown without the box too (`ScopeLine`). */
  scoped: boolean;
  icon: IconData | false;
  line: ReactNode;
  more: ReactNode;
}

/**
 * Which chat the box's questions go to is still being found (`failure`
 * undefined), or core couldn't say, and why.
 */
export interface FindingChat {
  failure: string | undefined;
}

/** Where nobody picks a model. */
export const noModels: readonly string[] = [];

/**
 * Whether a question has no model it may name (`model` empty): the
 * organization has no AI provider to call yet, or none of its models is
 * chosen. Nothing is sent then.
 */
export const lacksModel = (model: string | undefined): boolean => model === "";

/**
 * Whether the box is off: the models are read (`offered`), and there is
 * none to name, as no AI provider is connected (`NoProviderBox`).
 */
export const boxOff = (offered: unknown, model: string | undefined): boolean =>
  offered !== undefined && lacksModel(model);

/**
 * Where a question names a model (`model` given) but there are none to
 * name: the way to connect an AI provider, under the questions asked in
 * the box's place.
 */
export const NoModelNotice = ({
  model,
  models,
}: {
  model: string | undefined;
  /** Undefined while core hasn't said which yet. */
  models: readonly string[] | undefined;
}) =>
  model === undefined || models === undefined || models.length > 0 ? null : (
    <ConnectAiProvider />
  );

/**
 * Over the words in the box: the words of an answer it asks about, then
 * the files; neither to be taken out while the question is on its way.
 */
const overWords = ({
  files,
  quote,
  busy,
  onRemoveFile,
  onRemoveQuote,
  toWords,
}: {
  files: readonly CardFile[];
  quote: string | undefined;
  busy: boolean;
  onRemoveFile: ((id: string) => void) | undefined;
  onRemoveQuote: () => void;
  /** Puts the cursor in the words, once what held the focus is taken out. */
  toWords: () => void;
}) =>
  files.length === 0 && quote === undefined ? null : (
    <PromptInputHeader>
      {quote === undefined ? null : (
        <QuotedInBox
          onRemove={
            busy
              ? undefined
              : () => {
                  onRemoveQuote();
                  toWords();
                }
          }
          quote={quote}
        />
      )}
      {files.length === 0 ? null : (
        <TrayFiles
          files={files}
          onRemove={
            busy || onRemoveFile === undefined
              ? undefined
              : (id) => {
                  onRemoveFile(id);
                  if (files.length === 1) {
                    toWords();
                  }
                }
          }
        />
      )}
    </PromptInputHeader>
  );

const fileToken = ({ id, file }: PendingFile, description: string) => ({
  type: "attachment",
  id,
  value: id,
  label: file.name,
  data: {
    file,
    description,
    icon: fileMark(fileMediaType(file.name)),
  },
});

type AttachFiles = (
  files: readonly File[],
  insert: (added: readonly PendingFile[]) => void
) => void;

/**
 * What is pasted while nothing that takes text holds the focus (a click
 * in the thread took it from the box) goes into the box, at the end of its
 * words, with the cursor after it, as in T3 Code; its files as files.
 * Never while something lies over the page, nor for a box out of sight.
 */
const usePasteAnywhere = ({
  description,
  controller,
  inSight,
  off,
  onAttach,
}: {
  controller: TokenInputController;
  inSight: boolean;
  /** The box takes nothing (no AI provider). */
  off: boolean;
  description: string;
  onAttach: AttachFiles | undefined;
}): void => {
  const pasted = useEffectEvent((event: ClipboardEvent) => {
    const data = event.clipboardData;
    const { target } = event;
    if (
      off ||
      data === null ||
      event.defaultPrevented ||
      (target instanceof Element && target.closest(typedIn) !== null) ||
      document.querySelector(overPage) !== null
    ) {
      return;
    }
    const files = [...data.files];
    const text = data.getData("text/plain");
    const withFiles = files.length > 0 && onAttach !== undefined;
    if (!withFiles && text === "") {
      return;
    }
    event.preventDefault();
    controller.focus({ at: "end" });
    if (withFiles) {
      onAttach(files, (added) => {
        controller.insert(
          [...added.map((each) => fileToken(each, description)), text],
          { at: "end" }
        );
      });
    } else {
      controller.insert(text);
    }
  });
  useEffect(() => {
    if (inSight) {
      document.addEventListener("paste", pasted);
    }
    return () => {
      document.removeEventListener("paste", pasted);
    };
  }, [inSight]);
};

/**
 * The tray over the box: a question offered over the person's draft, else
 * what the question is about; none while there is neither. Made by a call, not a component of its own: PromptInput
 * finds its banner and note among its own children only.
 */
const trayOver = (
  subject: SubjectBar | undefined,
  offer: AskOffer | undefined
) => {
  if (offer !== undefined) {
    return (
      <PromptInputBanner
        action={<AskOfferActions offer={offer} />}
        icon={MessageSquareIcon}
      >
        <AskOfferWords offer={offer} />
      </PromptInputBanner>
    );
  }
  return subject === undefined ? null : (
    <PromptInputBanner action={subject.more} icon={subject.icon}>
      {subject.line}
    </PromptInputBanner>
  );
};

// Draft offsets count the written forms of pills. Only plain text can
// be split by a file, and consecutive files can share the same offset.
const withFiles = (
  parts: BoxValue,
  files: readonly PendingFile[],
  description: string
): BoxValue => {
  if (files.length === 0) {
    return parts;
  }
  const value: BoxValue = [];
  let index = 0;
  let start = 0;
  for (const part of parts) {
    const end = start + wordsOf(part).length;
    let rest = part;
    for (let file = files[index]; file !== undefined; file = files[index]) {
      const at = file.offset ?? end;
      if (at > start && (typeof rest !== "string" || at > end)) {
        break;
      }
      if (typeof rest === "string" && at > start) {
        value.push(rest.slice(0, at - start));
        rest = rest.slice(at - start);
        start = at;
      }
      value.push(fileToken(file, description));
      if (file.spaceAfter && typeof rest === "string" && rest.startsWith(" ")) {
        rest = rest.slice(1);
        start += 1;
      }
      index += 1;
    }
    if (rest !== "") {
      value.push(rest);
    }
    start = end;
  }
  return [
    ...value,
    ...files.slice(index).map((file) => fileToken(file, description)),
  ];
};

/** Where no model thinks, or nobody picks how hard. */
const noEfforts: Readonly<Record<string, ModelEfforts>> = {};

/** Where nothing is mentioned. */
const noMentions: readonly BoxMention[] = [];

/** Where no file waits for the question. */
const noFiles: readonly CardFile[] = [];
const noInlineFiles: readonly PendingFile[] = [];

/**
 * Sending from the box: at once where it can; asked before core has said
 * which models there are (`offered` undefined, no `model` yet), or which
 * chat it goes to (`finding`), held, the box saying it goes, and sent once
 * core has, with no second press. Stop lets a held question go unsent; when
 * core can't say (`unavailable`, or `finding`'s own, why), it goes unsent
 * too, and the box says why, its words kept. Never while a question is on its way, nor with nothing
 * typed; while Grasp answers too, as core queues it (`ChatsApi.send`).
 */
const useSend = ({
  text,
  busy,
  offered,
  model,
  unavailable: modelsUnavailable,
  finding,
  onSend,
}: {
  text: string;
  busy: boolean;
  offered: readonly string[] | undefined;
  model: string | undefined;
  unavailable: string | undefined;
  finding: FindingChat | undefined;
  onSend: () => void;
}): {
  held: boolean;
  /** Why a held question didn't go. */
  heldFailure: string | undefined;
  submit: () => void;
  /** Lets a held question go unsent. */
  letGo: () => void;
} => {
  const asked = text.trim() !== "";
  const unavailable = modelsUnavailable ?? finding?.failure;
  const canSend = asked && !busy && !lacksModel(model) && finding === undefined;
  const loading =
    finding !== undefined || (offered === undefined && lacksModel(model));
  const [held, setHeld] = useState(false);
  const [heldFailure, setHeldFailure] = useState<string>();
  // How many held questions were let go: each sends once, after the render.
  const [released, setReleased] = useState(0);
  if (held && unavailable !== undefined) {
    setHeld(false);
    setHeldFailure(unavailable);
  } else if (held && !loading) {
    setHeld(false);
    setReleased(released + 1);
  }
  // Typing again takes the held question's failure away, as a send's; so
  // does reading the models once more and finding them (Try again).
  const [failedOn, setFailedOn] = useState(text);
  if (
    heldFailure !== undefined &&
    (failedOn !== text || unavailable === undefined)
  ) {
    setHeldFailure(undefined);
  }
  const sendReleased = useEffectEvent(() => {
    if (canSend) {
      onSend();
    }
  });
  useEffect(() => {
    if (released > 0) {
      sendReleased();
    }
  }, [released]);
  return {
    held,
    heldFailure,
    submit: () => {
      setHeldFailure(undefined);
      if (canSend) {
        onSend();
      } else if (asked && loading && unavailable !== undefined) {
        setFailedOn(text);
        setHeldFailure(unavailable);
      } else if (asked && loading) {
        setFailedOn(text);
        setHeld(true);
      }
    },
    letGo: () => {
      setHeld(false);
    },
  };
};

/** Whether two runs of mentions name the same things, in the same order, by the same words. */
const sameMentions = (
  a: readonly BoxMention[],
  b: readonly BoxMention[]
): boolean =>
  a.length === b.length &&
  a.every(
    (each, index) =>
      each.kind === b[index]?.kind &&
      each.id === b[index]?.id &&
      each.face === b[index]?.face &&
      each.label === b[index]?.label
  );

const sameBoxValue = (a: BoxValue, b: BoxValue): boolean => {
  const draftA = draftOf(a);
  const draftB = draftOf(b);
  return (
    draftA.text === draftB.text &&
    draftA.files.length === draftB.files.length &&
    draftA.files.every(
      ({ id, offset }, i) =>
        draftB.files[i]?.id === id && draftB.files[i]?.offset === offset
    ) &&
    sameMentions(mentionsOf(a), mentionsOf(b))
  );
};

/**
 * The box's value, which follows the page's words: where the page sets
 * other words (cleared once sent, a question picked under the box), or
 * other mentions for the same words (a connector's name started a question
 * as plain words before), the box takes them, its mentions as tokens.
 */
const useBoxValue = (
  text: string,
  mentions: readonly BoxMention[],
  description: string,
  files: readonly PendingFile[] = noInlineFiles
): [BoxValue, (value: BoxValue) => void] => {
  const [value, setValue] = useState<BoxValue>(() =>
    withFiles(valueFor(text, mentions), files, description)
  );
  // The mentions the page gave when the box last followed them: only a
  // change of them is taken, once, so a mention the words don't hold is
  // never asked for again.
  const [given, setGiven] = useState(mentions);
  const newMentions = mentions !== given;
  if (newMentions) {
    setGiven(mentions);
  }
  const draft = draftOf(value);
  if (
    draft.text !== text ||
    files.length !== draft.files.length ||
    files.some(({ id }, i) => draft.files[i]?.id !== id) ||
    (newMentions && !sameMentions(mentionsOf(value), mentions))
  ) {
    const next = withFiles(valueFor(text, mentions), files, description);
    if (!sameBoxValue(value, next)) {
      setValue(next);
    }
  }
  return [value, setValue];
};

/** That the connection to Grasp is coming back, as the line under the box says it. */
const Reconnecting = () => {
  const { t } = useLingui();
  return (
    <>
      <Spinner />
      {t`Reconnecting to Grasp…`}
    </>
  );
};

/** What the tray under the box says, and what to do about it. */
interface Said {
  words: ReactNode;
  action?: ReactNode;
}

/**
 * The tray under the box: what went wrong (`said`), else why nothing can be
 * asked yet (`unavailable`), with the way to read the models again beside
 * either way of saying it, else that the connection is coming back, else
 * none.
 */
const noteOf = (
  said: string | undefined,
  unavailable: string | undefined,
  onRetry: (() => void) | undefined,
  reconnecting: boolean
): Said | undefined => {
  const words = said ?? unavailable;
  if (words !== undefined) {
    return words === unavailable && onRetry !== undefined
      ? { words, action: <RetryModels onRetry={onRetry} /> }
      : { words };
  }
  return reconnecting ? { words: <Reconnecting /> } : undefined;
};

/**
 * Where the box and its Send stand (`promptStatusOf`) while the answer is
 * `answer`: waiting on its person, Grasp works on nothing, so Send is Stop
 * still, with no working light on the box. In a Soul's chat (`unlit`) the
 * box never lights: the Soul's own head says it works (soul-line.tsx).
 */
const statusesOf = ({
  answer,
  unlit,
  ...box
}: Omit<Parameters<typeof promptStatusOf>[0], "running"> & {
  answer: AnswerUnderWay | undefined;
  unlit: boolean | undefined;
}): { box: PromptStatus; send: PromptStatus } => {
  const send = promptStatusOf({ running: answer !== undefined, ...box });
  return {
    box:
      (unlit === true && send !== "error") ||
      (answer === "waiting" && send === "streaming")
        ? "ready"
        : send,
    send,
  };
};

/** The box to ask in. Controlled: the page keeps the text and the model. */
export const Composer = ({
  text: whole,
  onText: onWhole,
  stopNote,
  chatId,
  mentions = noMentions,
  onMentions,
  models: offered,
  personalModels,
  organizationModels,
  endpointLabels,
  model,
  credential,
  onModel,
  efforts = noEfforts,
  effort,
  onEffort,
  unavailable,
  personalUnavailable,
  onRetry,
  finding,
  answer,
  unlit,
  busy,
  failure,
  reconnecting = false,
  onSend,
  onStop,
  compact = true,
  dictates = true,
  label,
  placeholder,
  before,
  children,
  subject,
  offer,
  files = noFiles,
  inlineFiles,
  onInlineFiles,
  onAttach,
  onRemoveFile,
  plan,
  style,
}: {
  text: string;
  onText: (text: string) => void;
  /**
   * Why dictating stopped on its own, kept where the text is: a box that
   * goes mid-dictation leaves the line under it to the box that comes.
   */
  stopNote?: StopNote;
  /** The mentions the page holds: where it sets words, they stand as tokens. */
  mentions?: readonly BoxMention[];
  chatId?: string | undefined;
  /** The mentions in what is typed, as they change. */
  onMentions?: (mentions: readonly BoxMention[]) => void;
  /**
   * The models a question may name, the default first, and the one it
   * names; none where nobody picks one, and undefined too while core
   * hasn't said which yet.
   */
  models?: readonly string[];
  personalModels?: readonly string[];
  organizationModels?: readonly string[];
  endpointLabels?: Readonly<Record<string, string>>;
  model?: string;
  credential?: ChatQuestionCredential;
  onModel?: (model: string, credential?: ChatQuestionCredential) => void;
  /**
   * The efforts each of `models` takes (`chats.offered()`), the one the
   * question names, and what picks a model at an effort; none for a model
   * that doesn't think, which is a plain choice in the menu, and the box
   * then shows the model alone.
   */
  efforts?: Readonly<Record<string, ModelEfforts>>;
  effort?: ModelEffort;
  onEffort?: (
    model: string,
    effort: ModelEffort,
    credential?: ChatQuestionCredential
  ) => void;
  /** Why core can't say which models there are, while it can't: a question held for them goes unsent. */
  unavailable?: string;
  personalUnavailable?: boolean;
  /** Reads the models once more, beside why they can't be read. */
  onRetry?: () => void;
  /** While the chat its questions go to is being found: a question is held for it. */
  finding?: FindingChat | undefined;
  /** Grasp's answer in this chat while it hasn't ended: none otherwise. */
  answer?: AnswerUnderWay;
  /** Draws no working light on the box: something else says it works. */
  unlit?: boolean;
  /** Whether a question or a stop is on its way to core. */
  busy: boolean;
  /** Why the last question didn't go, under the box; its words are kept. */
  failure?: string;
  /** The connection to Grasp is gone and coming back: said under the box. */
  reconnecting?: boolean;
  onSend: (question: string) => void;
  /** Stops the answer being written; only where one can be. */
  onStop?: () => void;
  /**
   * The capsule: one row, its tools, the text and Send side by side,
   * opening into a card once the words take more than their line.
   * Without it, the card at every length.
   */
  compact?: boolean;
  /** Whether it is in sight: it offers dictation then, and takes what is pasted beside it. */
  dictates?: boolean;
  /** What the box is called; "Your question" without it. */
  label?: string;
  placeholder?: string;
  /** At the end of the box, before what answers: such as the way back to Grasp's questions. */
  before?: ReactNode;
  /** After Send: such as the way to open the chat from its bar. */
  children?: ReactNode;
  /** What the question is about: a tray that looks out over the box. */
  subject?: SubjectBar;
  /** A question asked from the page over a draft, offered in that tray's place (ask-offer.tsx). */
  offer?: AskOffer;
  /** The files the question will carry, each shown as a card. */
  files?: readonly CardFile[];
  /** Adds files to the question; without it, the box takes none. */
  onAttach?: AttachFiles;
  inlineFiles?: readonly PendingFile[];
  onInlineFiles?: (files: readonly PendingFile[]) => void;
  onRemoveFile?: (id: string) => void;
  /** Plan mode: only in an App's chat, where the box turns it on and off. */
  plan?: BoxPlan;
  /** Layout only: where the box sits and how wide it is (Damsko's PromptInput's own width at most, by default). */
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const mentioning = onMentions !== undefined;
  // What of an answer it asks about goes before the person's words, in one
  // text (quote.ts): the box shows it apart.
  const { quote, words: text } = quoteOf(whole);
  const onText = (next: string) => {
    onWhole(withQuote(next, quote));
  };
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [controller] = useState(createTokenInputController);
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [menu] = useState(createTriggerMenuController);
  const description = t`Attachment`;
  const [value, setValue] = useBoxValue(
    text,
    mentions,
    description,
    inlineFiles
  );
  const words = textOf(value);
  const question = askedWords(words, files);
  const models = offered ?? noModels;
  // No AI provider to call yet: the box takes nothing. Not while the models
  // are still being read, so what is typed then stays.
  const noProvider = boxOff(offered, model);
  // The person's own working light (Settings › Appearance).
  const light = useOwnComposerLight();
  // A box turned off (no AI provider) stops dictating into it at once.
  const dictation = useDictation(text, onText, {
    off: !dictates || noProvider,
    note: stopNote,
  });
  const { held, heldFailure, submit, letGo } = useSend({
    text: question,
    busy,
    offered,
    model,
    unavailable,
    finding,
    onSend: () => {
      onSend(withQuote(question, quote));
    },
  });
  const failed = heldFailure ?? failure;
  const note = noteOf(
    dictation.problem ?? failed,
    unavailable,
    onRetry,
    reconnecting
  );
  const typed = question.trim() !== "";
  const canConnect = useAdmin();
  usePasteAnywhere({
    controller,
    inSight: dictates,
    off: noProvider,
    onAttach,
    description,
  });
  const status = statusesOf({
    answer,
    unlit,
    typed,
    busy: busy || held,
    failed: failed !== undefined,
  });
  const answerer = modelPicker({
    inFooter: !compact,
    plan,
    before,
    credential,
    effort,
    efforts,
    endpointLabels,
    model,
    models,
    onEffort,
    onModel,
    organizationModels,
    personalModels,
  });

  const layout = style === undefined ? {} : { style };
  // No AI provider to call yet: the box says so in its own place, and is
  // nothing else (no-provider-box.tsx).
  if (noProvider) {
    return (
      <>
        <NoProviderBox
          personal={personalUnavailable === true}
          canConnect={canConnect}
          {...layout}
        />
        {before}
      </>
    );
  }
  return (
    <>
      <PromptInput
        accent={light}
        compact={compact}
        controller={controller}
        codec={boxCodec}
        onFiles={(chosen, insert) => {
          if (onAttach === undefined) {
            insert([]);
            return;
          }
          onAttach(chosen, (added) => {
            insert(added.map((each) => fileToken(each, description)));
          });
        }}
        // A picture over the words is a question of its own.
        wordless={files.length > 0}
        voiceField={loadVoiceHill}
        maxLength={maxQuestionLength - (whole.length - text.length)}
        onSubmit={() => {
          // What this send meets is newer than why dictating stopped before it.
          dictation.clearProblem();
          submit();
        }}
        onValueChange={(next) => {
          const draft = draftOf(next);
          setValue(next);
          onInlineFiles?.(draft.files);
          onText(draft.text);
          onMentions?.(mentionsOf(next));
        }}
        status={status.box}
        {...layout}
        value={value}
      >
        {trayOver(subject, offer)}
        {overWords({
          files,
          quote,
          busy,
          onRemoveFile,
          onRemoveQuote: () => {
            onWhole(text);
          },
          toWords: () => {
            controller.focus({ at: "end" });
          },
        })}
        {/* Under the box: why dictating stopped, else why the last question
          didn't go, else why none can be asked, else that the connection is
          coming back. Each send clears the first, so the newest shows. */}
        {note === undefined ? null : (
          <PromptInputNote action={note.action}>{note.words}</PromptInputNote>
        )}
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={label ?? t`Your question`}
            {...(placeholder === undefined ? {} : { placeholder })}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <BoxTools
            before={before}
            answerer={answerer}
            typed={typed}
            onMention={mentionFrom(mentioning, controller, menu, words)}
            plan={plan}
            modeDisabled={!dictates || busy}
            attaches={onAttach !== undefined}
            compact={compact}
            speech={dictation.speech}
            unavailable={dictation.unavailable}
            // Stop lets a held question go; else it stops the answer, where one can be.
            stop={held ? letGo : onStop}
            status={status.send}
          >
            {children}
          </BoxTools>
        </PromptInputFooter>
      </PromptInput>
      {/* Beside the form, so nothing pressed in it sends the question. */}
      {mentioning ? (
        <MentionPanel chatId={chatId} controller={controller} menu={menu} />
      ) : null}
    </>
  );
};
