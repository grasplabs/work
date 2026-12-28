import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelEfforts,
} from "@grasp-os/shared/models";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { PromptInputMenuChip } from "@grasp-os/ui/components/prompt-input";
import { Icon, SparklesIcon } from "@grasp-os/ui/lib/icons";
import { msg, select } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { makerMark } from "../../frame/brands.ts";
import { choiceLines } from "./choice-lines-styles.ts";
import { isEffort } from "./model-choice.ts";
import { shownModelName } from "./model-names.ts";

// The model that answers, by its short name at the box's end (composer.tsx),
// and the menu that lists the models, each that thinks with how hard. A
// maker's mark is the product's own only for an AI provider whose id is
// exactly one it has a mark for (frame/brands.ts), else Damsko's first letter.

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
  modelChip: {
    flexBasis: 0,
    flexGrow: 1,
    maxWidth: "max-content",
    minWidth: 0,
  },
  modelName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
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
              <span {...stylex.props(choiceLines.both)}>
                <span>{t(effortNames[level])}</span>
                <span {...stylex.props(choiceLines.words)}>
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
 * AI and the company's AI models are available, renders two clear sections so
 * the user can switch per message without ambiguity.
 */
export const ModelPicker = ({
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
    name = t`${shown} (your company’s AI)`;
    triggerText = t`${shown} · Company`;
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
              <DropdownMenuLabel>{t`Your company’s AI`}</DropdownMenuLabel>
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
export const showsModelPicker = ({
  models,
  model,
  onModel,
}: ModelShown): boolean =>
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
