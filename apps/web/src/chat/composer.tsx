import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import type { ModelEffort } from "@grasp-os/shared/models";
import { Button } from "@grasp-os/ui/components/button";
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEffort,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorMaker,
  ModelSelectorMakers,
  ModelSelectorName,
  ModelSelectorTrigger,
} from "@grasp-os/ui/components/model-selector";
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
  PromptInputMention,
  PromptInputNote,
  PromptInputSpeechButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
} from "@grasp-os/ui/components/prompt-input";
import type { PromptInputSpeechButtonProps } from "@grasp-os/ui/components/prompt-input";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Icon, SquareIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { msg, select } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { parseIntegrationKey } from "../connections/integrations.ts";
import { makerMark } from "../frame/brands.ts";
import { useNarrow } from "../onboarding/use-narrow.ts";
import { useAdmin } from "../use-admin.ts";
import { DictationHeard } from "../voice/dictation-heard.tsx";
import { loadVoiceHill } from "../voice/voice-hill-load.ts";
import { FileCards } from "./chat-files.tsx";
import type { CardFile } from "./chat-files.tsx";
import { promptStatusOf } from "./chat-states.ts";
import type { AnswerUnderWay, PromptStatus } from "./chat-states.ts";
import { useOwnComposerLook } from "./composer-look.ts";
import { ConnectAiProvider } from "./connect-ai-provider.tsx";
import { useDictation } from "./dictation.ts";
import type { StopNote } from "./dictation.ts";
import {
  mentionsOf,
  textOf,
  useMentionables,
  useMentionTriggers,
} from "./mentions.tsx";
import type { BoxMention, BoxValue } from "./mentions.tsx";
import { isEffort } from "./model-choice.ts";

// Where a question is written, on Damsko's PromptInput: a card that grows
// with what is typed; at its foot, the add menu (files or photos, also
// pasted or dropped); on the right, the model that answers (its maker's
// mark, its name) and how hard it thinks in one Model selector, then the
// microphone (dictation.ts); then Send, quiet until something is typed, which
// is Stop while Grasp answers (its status from the chat: chat-states.ts),
// and what the page adds. While Grasp answers the box still takes a
// question, which core queues for it (`ChatsApi.send`): once something is
// typed, Send sends it and Stop stands beside it. In one row (the chat's idle bar) the text stands
// between the add menu and the rest, the model only once something is
// typed, so the placeholder keeps its room, as on #2503. `@` mentions the
// Apps, workflows and people (mentions.tsx). The text is the
// page's (use-ask.ts): the box follows it, and tells it each change. Files
// are the page's too: whatever is picked, pasted or dropped is handed to
// it, which checks each (a kind it doesn't take is said under the box)
// and shows each as a card over the text until the question carries them.
// While the organization has no AI provider, the box takes nothing and its
// banner says how to connect one. A maker's mark is the product's own only
// for an AI provider whose id is exactly one it has a mark for
// (frame/brands.ts), else Damsko's first letter.

const styles = stylex.create({
  // The files take the header's whole line, their cards 16px from the
  // card's top and side and the text 12px under them, as #2503's and as
  // Damsko's own PromptInputAttachments (its `attachments` style), which
  // shows only files the box keeps itself: the row keeps 4px of its own
  // round them for a focus ring.
  files: {
    position: "relative",
    zIndex: 2,
    flexBasis: `calc(100% + 2 * ${space["1"]})`,
    flexShrink: 0,
    minWidth: 0,
    marginInline: `calc(-1 * ${space["1"]})`,
    marginBlockStart: `calc(-1 * ${space["1"]})`,
    marginBlockEnd: `calc(${space["3"]} - ${space["1"]} - ${space["4"]})`,
  },
});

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
export const modelName = (model: string): string =>
  (model.split("/").at(-1) ?? model).replace(/^gpt(?=-|$)/iu, "GPT");

/** Who makes `model`: the first part of its ID (`anthropic/…`). */
const makerOf = (model: string): string => model.split("/")[0] ?? "";

/** A maker as people know it: the AI provider's name, else its ID. */
const makerName = (maker: string): string => {
  const provider = aiProviderIdSchema.safeParse(maker);
  return provider.success ? aiProviders[provider.data].label : maker;
};

/** How each effort is called, least first. */
const effortNames = {
  low: msg({ message: "Low", context: "thinking effort" }),
  medium: msg({ message: "Medium", context: "thinking effort" }),
  high: msg({ message: "High", context: "thinking effort" }),
  xhigh: msg({ message: "Extra high", context: "thinking effort" }),
  max: msg({ message: "Max", context: "thinking effort" }),
} as const;

/** Which model answers the next question, and how hard it thinks first, as one Model selector. */
const ModelPicker = ({
  models,
  model,
  onModel,
  efforts,
  effort,
  onEffort,
}: {
  models: readonly string[];
  model: string;
  onModel: (model: string) => void;
  efforts: readonly ModelEffort[];
  effort: ModelEffort | undefined;
  onEffort: ((effort: ModelEffort) => void) | undefined;
}) => {
  const { t } = useLingui();
  const name = modelName(model);
  const thinks = efforts.length > 0 && onEffort !== undefined;
  const makers = [...new Set(models.map(makerOf))];
  const level =
    thinks && effort !== undefined ? t(effortNames[effort]) : undefined;
  const chosenMark = makerMark(makerOf(model));
  return (
    <ModelSelector
      onValueChange={onModel}
      value={model}
      {...(thinks
        ? {
            effort: effort ?? "",
            onEffortChange: (next: string) => {
              if (isEffort(next) && efforts.includes(next)) {
                onEffort(next);
              }
            },
          }
        : {})}
    >
      <ModelSelectorTrigger
        aria-label={
          thinks && effort !== undefined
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
        {/* The chosen model with its maker's mark, then its name. */}
        {chosenMark === undefined ? null : (
          <ModelSelectorLogo logo={chosenMark} />
        )}
        <ModelSelectorName>
          {level === undefined ? name : `${name} · ${level}`}
        </ModelSelectorName>
      </ModelSelectorTrigger>
      <ModelSelectorContent side="top">
        <ModelSelectorInput />
        {makers.length > 1 ? (
          <ModelSelectorMakers>
            {makers.map((maker) => {
              const mark = makerMark(maker);
              return (
                <ModelSelectorMaker
                  aria-label={makerName(maker)}
                  key={maker}
                  value={maker}
                  {...(mark === undefined ? {} : { logo: mark })}
                />
              );
            })}
          </ModelSelectorMakers>
        ) : null}
        <ModelSelectorList>
          <ModelSelectorEmpty />
          {makers.map((maker) => {
            const mark = makerMark(maker);
            return (
              <ModelSelectorGroup
                heading={makerName(maker)}
                key={maker}
                value={maker}
              >
                {models
                  .filter((each) => makerOf(each) === maker)
                  .map((each) => (
                    <ModelSelectorItem
                      {...(each === models[0]
                        ? { description: t`The default` }
                        : {})}
                      key={each}
                      value={each}
                    >
                      {mark === undefined ? null : (
                        <ModelSelectorLogo logo={mark} />
                      )}
                      <ModelSelectorName>{modelName(each)}</ModelSelectorName>
                    </ModelSelectorItem>
                  ))}
              </ModelSelectorGroup>
            );
          })}
        </ModelSelectorList>
        {thinks ? (
          <ModelSelectorEffort
            heading={t`How hard it thinks`}
            levels={efforts.map((each) => ({
              value: each,
              label: t(effortNames[each]),
            }))}
          />
        ) : null}
      </ModelSelectorContent>
    </ModelSelector>
  );
};

/** The add menu: files or photos. */
const AddMenu = () => {
  const { t } = useLingui();
  return (
    <PromptInputActionMenu>
      <PromptInputActionMenuTrigger aria-label={t`Add`} />
      <PromptInputActionMenuContent>
        <PromptInputActionAddAttachments>
          {t`Add files or photos`}
        </PromptInputActionAddAttachments>
      </PromptInputActionMenuContent>
    </PromptInputActionMenu>
  );
};

/**
 * The box's tools: at the start the add menu and what answers; at the end
 * the microphone, Send (or Stop) and what the page adds. In one row the
 * text stands between the two, and what answers stands at the end, before
 * the microphone, as #2503's bar has it (on a phone once something is
 * typed).
 */
const BoxTools = ({
  attaches,
  compact,
  typed,
  answerer,
  speech,
  stop,
  running,
  status,
  children,
}: {
  attaches: boolean;
  compact: boolean;
  /** Something is typed: in one row on a phone, what answers shows only then. */
  typed: boolean;
  answerer: ReactNode;
  speech: PromptInputSpeechButtonProps | undefined;
  stop: (() => void) | undefined;
  /**
   * Grasp answers: with something typed, Send sends it for core to queue,
   * and Stop stands of its own before it.
   */
  running: boolean;
  /** Where Send (or Stop) stands: Stop while the answer hasn't ended and nothing is typed. */
  status: PromptStatus;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  // In one row on a phone, what answers folds away at rest, so the
  // placeholder keeps its room, as #2503's row does.
  const phone = useNarrow();
  const folded = compact && phone && !typed;
  return (
    <>
      <PromptInputTools>{attaches ? <AddMenu /> : null}</PromptInputTools>
      <PromptInputTools align="end">
        {folded ? null : answerer}
        {speech === undefined ? null : <PromptInputSpeechButton {...speech} />}
        {running && typed && stop !== undefined ? (
          <Button
            aria-label={t({ message: "Stop", context: "stop an answer" })}
            onClick={(event) => {
              // It goes as the answer stops, and the focus with it: pressed
              // by the keys, the text takes it, as PromptInputSubmit's Stop
              // gives it; a tap leaves a phone's keyboard down.
              const text =
                event.detail === 0
                  ? event.currentTarget
                      .closest("form")
                      ?.querySelector<HTMLElement>("[contenteditable=true]")
                  : undefined;
              stop();
              text?.focus();
            }}
            size="icon-sm"
          >
            <Icon icon={SquareIcon} />
          </Button>
        ) : null}
        <PromptInputSubmit
          status={status}
          {...(stop === undefined ? {} : { onStop: stop })}
        />
        {children}
      </PromptInputTools>
    </>
  );
};

/** What the box shows of the model: the Model selector, when it has one to pick. */
interface ModelShown {
  models: readonly string[] | undefined;
  model: string | undefined;
  onModel: ((model: string) => void) | undefined;
  efforts: readonly ModelEffort[];
  onEffort: ((effort: ModelEffort) => void) | undefined;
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
  shown.efforts.length > 0 &&
  shown.onEffort !== undefined;

/** The model to answer with, to pick. */
const Answerer = ({
  models,
  model,
  onModel,
  efforts,
  effort,
  onEffort,
}: {
  models: readonly string[];
  model: string | undefined;
  onModel: ((model: string) => void) | undefined;
  efforts: readonly ModelEffort[];
  effort: ModelEffort | undefined;
  onEffort: ((effort: ModelEffort) => void) | undefined;
}) =>
  showsModelPicker({ models, model, onModel, efforts, onEffort }) &&
  model !== undefined &&
  onModel !== undefined ? (
    <ModelPicker
      effort={effort}
      efforts={efforts}
      model={model}
      models={models}
      onEffort={onEffort}
      onModel={onModel}
    />
  ) : null;

/** The files the question will carry, over the text: not removable while it is on its way. */
const BoxFiles = ({
  files,
  busy,
  onRemove,
}: {
  files: readonly CardFile[];
  busy: boolean;
  onRemove: ((id: string) => void) | undefined;
}) =>
  files.length === 0 ? null : (
    <div {...stylex.props(styles.files)}>
      <FileCards files={files} onRemove={busy ? undefined : onRemove} />
    </div>
  );

/**
 * What the question is about, on the band above the box (subject-bar.tsx):
 * the kind's mark, the line (its name), and what else at its end ("+N").
 */
export interface SubjectBar {
  icon: IconData;
  line: ReactNode;
  more: ReactNode;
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
 * No AI provider to call yet: the box's banner, with the way to connect one
 * for whoever can (`canConnect`). Made by a call, not a component of its
 * own: PromptInput finds its banner and note among its own children only.
 */
const noProviderBanner = (canConnect: boolean) => (
  <PromptInputBanner
    action={
      canConnect ? (
        <Button asChild size="sm" variant="outline">
          <Link to="/settings/ai-providers">
            <Trans>Go to AI providers</Trans>
          </Link>
        </Button>
      ) : undefined
    }
    variant="warning"
  >
    {canConnect ? (
      <Trans>Connect an AI provider to start asking</Trans>
    ) : (
      <Trans>
        Connect an AI provider to start asking. Ask your admin to connect one.
      </Trans>
    )}
  </PromptInputBanner>
);

/** What the question is about, as the band above the box; a call too, as `noProviderBanner`. */
const subjectBanner = (subject: SubjectBar | undefined) =>
  subject === undefined ? null : (
    <PromptInputBanner action={subject.more} icon={subject.icon}>
      {subject.line}
    </PromptInputBanner>
  );

/**
 * Hands every file picked, pasted or dropped on the box to the page, which
 * keeps them: the box's own list stays empty.
 */
const FilesToPage = ({
  onAttach,
}: {
  onAttach: ((files: readonly File[]) => void) | undefined;
}) => {
  const { files, clear } = usePromptInputAttachments();
  useEffect(() => {
    if (files.length > 0) {
      onAttach?.(files.map(({ file }) => file));
      clear();
    }
  }, [files, onAttach, clear]);
  return null;
};

/** What `@` offers in a box that mentions: read from core only there. */
const BoxMentions = () => {
  const triggers = useMentionTriggers(useMentionables());
  return <PromptInputMention triggers={triggers} />;
};

/** Where the model doesn't think, or nobody picks how hard. */
const noLevels: readonly ModelEffort[] = [];

/** Where nothing is mentioned. */
const noMentions: readonly BoxMention[] = [];

/** Where no file waits for the question. */
const noFiles: readonly CardFile[] = [];

/** The leading mark a mention token carries, when its kind has one (connector brand logo). */
const mentionTokenData = (
  mention: BoxMention
): Record<string, unknown> | undefined => {
  if (mention.kind === "connector") {
    const parsed = parseIntegrationKey(mention.id);
    if (parsed !== undefined && isBrand(parsed.id)) {
      return { icon: brands[parsed.id].logo };
    }
    if (parsed?.source === "composio") {
      return {
        logo: `/api/catalog/logos/composio/${encodeURIComponent(parsed.id)}`,
      };
    }
  }
  return undefined;
};

/**
 * The box's value for words the page set: plain words, each of the page's
 * mentions a token where its `@` and name stand.
 */
const valueFor = (text: string, mentions: readonly BoxMention[]): BoxValue => {
  const value: BoxValue = [];
  let rest = text;
  for (const mention of mentions) {
    const written = `${mention.trigger}${mention.label}`;
    const at = rest.indexOf(written);
    if (at !== -1) {
      const data = mentionTokenData(mention);
      value.push(rest.slice(0, at), {
        type: "mention",
        value: `${mention.kind}:${mention.id}`,
        label: mention.label,
        ...(data === undefined ? {} : { data }),
      });
      rest = rest.slice(at + written.length);
    }
  }
  value.push(rest);
  return value.filter((segment) => segment !== "");
};

/**
 * Sending from the box: at once where it can; asked before core has said
 * which models there are (`offered` undefined, no `model` yet), held, the
 * box saying it goes, and sent once core has, with no second press. Stop
 * lets a held question go unsent; when core can't say which models there
 * are (`unavailable`, why), it goes unsent too, and the box says why, its
 * words kept. Never while a question is on its way, nor with nothing
 * typed; while Grasp answers too, as core queues it (`ChatsApi.send`).
 */
const useSend = ({
  text,
  busy,
  offered,
  model,
  unavailable,
  onSend,
}: {
  text: string;
  busy: boolean;
  offered: readonly string[] | undefined;
  model: string | undefined;
  unavailable: string | undefined;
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
  const canSend = asked && !busy && !lacksModel(model);
  const loadingModels = offered === undefined && lacksModel(model);
  const [held, setHeld] = useState(false);
  const [heldFailure, setHeldFailure] = useState<string>();
  // How many held questions were let go: each sends once, after the render.
  const [released, setReleased] = useState(0);
  if (held && unavailable !== undefined) {
    setHeld(false);
    setHeldFailure(unavailable);
  } else if (held && !loadingModels) {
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
      } else if (asked && loadingModels && unavailable !== undefined) {
        setFailedOn(text);
        setHeldFailure(unavailable);
      } else if (asked && loadingModels) {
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
      each.label === b[index]?.label
  );

/**
 * The box's value, which follows the page's words: where the page sets
 * other words (cleared once sent, a question picked under the box), or
 * other mentions for the same words (a connector's name started a question
 * as plain words before), the box takes them, its mentions as tokens.
 */
const useBoxValue = (
  text: string,
  mentions: readonly BoxMention[]
): [BoxValue, (value: BoxValue) => void] => {
  const [value, setValue] = useState<BoxValue>(() => valueFor(text, mentions));
  // The mentions the page gave when the box last followed them: only a
  // change of them is taken, once, so a mention the words don't hold is
  // never asked for again.
  const [given, setGiven] = useState(mentions);
  const newMentions = mentions !== given;
  if (newMentions) {
    setGiven(mentions);
  }
  if (
    textOf(value) !== text ||
    (newMentions && !sameMentions(mentionsOf(value), mentions))
  ) {
    setValue(valueFor(text, mentions));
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

/**
 * The line under the box: what went wrong (`said`), else that the
 * connection is coming back, else none.
 */
const noteOf = (said: string | undefined, reconnecting: boolean): ReactNode => {
  if (said !== undefined) {
    return said;
  }
  return reconnecting ? <Reconnecting /> : undefined;
};

/**
 * Where the box and its Send stand (`promptStatusOf`) while the answer is
 * `answer`: waiting on its person, Grasp works on nothing, so Send is Stop
 * still, with no working light on the box.
 */
const statusesOf = ({
  answer,
  ...box
}: Omit<Parameters<typeof promptStatusOf>[0], "running"> & {
  answer: AnswerUnderWay | undefined;
}): { box: PromptStatus; send: PromptStatus } => {
  const send = promptStatusOf({ running: answer !== undefined, ...box });
  return {
    box: answer === "waiting" && send === "streaming" ? "ready" : send,
    send,
  };
};

/** The box to ask in. Controlled: the page keeps the text and the model. */
export const Composer = ({
  text,
  onText,
  stopNote,
  mentions = noMentions,
  onMentions,
  models: offered,
  model,
  onModel,
  efforts = noLevels,
  effort,
  onEffort,
  unavailable,
  answer,
  busy,
  failure,
  reconnecting = false,
  onSend,
  onStop,
  compact = false,
  dictates = true,
  label,
  placeholder,
  children,
  subject,
  files = noFiles,
  onAttach,
  onRemoveFile,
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
  /** The mentions in what is typed, as they change. */
  onMentions?: (mentions: readonly BoxMention[]) => void;
  /**
   * The models a question may name, the default first, and the one it
   * names; none where nobody picks one, and undefined too while core
   * hasn't said which yet.
   */
  models?: readonly string[];
  model?: string;
  onModel?: (model: string) => void;
  /**
   * The efforts `model` takes, least first, and the one the question
   * names; none for a model that doesn't think, which shows the model
   * alone.
   */
  efforts?: readonly ModelEffort[];
  effort?: ModelEffort;
  onEffort?: (effort: ModelEffort) => void;
  /** Why core can't say which models there are, while it can't: a question held for them goes unsent. */
  unavailable?: string;
  /** Grasp's answer in this chat while it hasn't ended: none otherwise. */
  answer?: AnswerUnderWay;
  /** Whether a question or a stop is on its way to core. */
  busy: boolean;
  /** Why the last question didn't go, under the box; its words are kept. */
  failure?: string;
  /** The connection to Grasp is gone and coming back: said under the box. */
  reconnecting?: boolean;
  onSend: () => void;
  /** Stops the answer being written; only where one can be. */
  onStop?: () => void;
  /** One row, its tools, the text and Send side by side: the chat's idle bar. */
  compact?: boolean;
  /** Whether it offers dictation now: not while it is out of sight. */
  dictates?: boolean;
  /** What the box is called; "Your question" without it. */
  label?: string;
  placeholder?: string;
  /** After Send: such as the way to open the chat from its bar. */
  children?: ReactNode;
  /** What the question is about: a band above the box, tucked under its top. */
  subject?: SubjectBar;
  /** The files the question will carry, each shown as a card. */
  files?: readonly CardFile[];
  /** Adds files to the question; without it, the box takes none. */
  onAttach?: (files: readonly File[]) => void;
  onRemoveFile?: (id: string) => void;
  /** Layout only: where the box sits and how wide it is (Damsko's PromptInput's own width at most, by default). */
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const mentioning = onMentions !== undefined;
  const [value, setValue] = useBoxValue(text, mentions);
  const models = offered ?? noModels;
  // No AI provider to call yet: the box takes nothing. Not while the models
  // are still being read, so what is typed then stays.
  const noProvider = offered !== undefined && lacksModel(model);
  // The person's own look at work (Settings › Appearance).
  const look = useOwnComposerLook();
  const dictation = useDictation(text, onText, {
    off: !dictates,
    note: stopNote,
  });
  const { held, heldFailure, submit, letGo } = useSend({
    text,
    busy,
    offered,
    model,
    unavailable,
    onSend,
  });
  const failed = heldFailure ?? failure;
  const note = noteOf(dictation.problem ?? failed, reconnecting);
  const typed = text.trim() !== "";
  const canConnect = useAdmin();
  const status = statusesOf({
    answer,
    typed,
    busy: busy || held,
    failed: failed !== undefined,
  });
  const answerer = (
    <Answerer
      effort={effort}
      efforts={efforts}
      model={model}
      models={models}
      onEffort={onEffort}
      onModel={onModel}
    />
  );

  return (
    <PromptInput
      accent={look.accent}
      compact={compact}
      heard={DictationHeard}
      voiceField={loadVoiceHill}
      disabled={noProvider}
      edge={look.edge}
      maxLength={maxQuestionLength}
      onSubmit={() => {
        // What this send meets is newer than why dictating stopped before it.
        dictation.clearProblem();
        submit();
      }}
      onValueChange={(next) => {
        setValue(next);
        onText(textOf(next));
        onMentions?.(mentionsOf(next));
      }}
      status={status.box}
      {...(style === undefined ? {} : { style })}
      value={value}
    >
      {/* The band above the box: no AI provider yet, else what the
          question is about. */}
      {noProvider ? noProviderBanner(canConnect) : subjectBanner(subject)}
      {/* Under the box: why dictating stopped, else why the last question
          didn't go, else that the connection is coming back. Each send
          clears the first, so the newest shows. */}
      {note === undefined ? null : <PromptInputNote>{note}</PromptInputNote>}
      {files.length === 0 ? null : (
        <PromptInputHeader>
          <BoxFiles busy={busy} files={files} onRemove={onRemoveFile} />
        </PromptInputHeader>
      )}
      <PromptInputBody>
        <PromptInputTextarea
          aria-label={label ?? t`Your question`}
          {...(placeholder === undefined ? {} : { placeholder })}
        />
      </PromptInputBody>
      <PromptInputFooter>
        <BoxTools
          answerer={answerer}
          typed={typed}
          attaches={onAttach !== undefined}
          compact={compact}
          speech={dictation.speech}
          // Stop lets a held question go; else it stops the answer, where one can be.
          stop={held ? letGo : onStop}
          running={answer !== undefined}
          status={status.send}
        >
          {children}
        </BoxTools>
      </PromptInputFooter>
      {mentioning ? <BoxMentions /> : null}
      {/* Without a way to attach, what is dropped or pasted goes nowhere. */}
      <FilesToPage onAttach={onAttach} />
    </PromptInput>
  );
};
