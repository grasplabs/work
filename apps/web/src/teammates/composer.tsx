import {
  addressIn,
  hasWords,
  holdsOtherMail,
  subjectFrom,
} from "@grasp-os/shared/pasted-mail";
import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@grasp-os/ui/components/attachment";
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputNote,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import { Suggestion, Suggestions } from "@grasp-os/ui/components/suggestion";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  CalendarIcon,
  Icon,
  PaperclipIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { t as tr } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { toText } from "@ui-sdk/react/token-input";
import { useEffect, useId, useRef, useState } from "react";
import type { Ref } from "react";

import { isAddress } from "../home/home-recipients.ts";
import { useCore } from "../use-core.ts";
import { blank, changeOf } from "./begun.ts";
import type { Before, Begun } from "./begun.ts";
import { fileKinds, problemWithFiles, withFiles } from "./files.ts";
import { keptAs, useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { PriceColumns } from "./parts.tsx";
import { send } from "./sending.ts";

// Where a request is written again in other words, in the box Grasp's chat is
// written in: whom the reply goes to and what it is about over the words.
// What is begun here is kept while they go about Grasp, files included.

const styles = stylex.create({
  // The group is as wide as what holds it: it has no width of its own to grow from.
  files: { width: "100%" },
  root: { gap: space["3"] },
  needs: { gap: space["2"] },
  card: { width: "100%", marginInline: "auto" },
  lines: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: "100%",
    minWidth: 0,
  },
  line: {
    display: "grid",
    gridTemplateColumns: "5rem minmax(0, 1fr)",
    alignItems: "center",
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  field: {
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    height: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["1"],
    appearance: "none",
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
    color: colors.foreground,
    caretColor: colors.pine,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
  },
  wrong: { color: colors.destructive },
  // Send in the green of the person's own bubble, as the chat has it.
  send: {
    display: "contents",
    "--damsko-info-subtle": colors.bubbleTinted,
    "--damsko-info": colors.mintDeep,
  },
});

const Line = ({
  label,
  value,
  placeholder,
  wrong,
  type,
  fieldRef,
  onWrite,
  onSend,
}: {
  label: string;
  value: string;
  placeholder: string;
  wrong: boolean;
  type: "email" | "text";
  fieldRef?: Ref<HTMLInputElement>;
  onWrite: (value: string) => void;
  /** Enter, which sends from here as it does from the words. */
  onSend: () => void;
}) => {
  const id = useId();
  return (
    <div {...stylex.props(styles.line)}>
      <label htmlFor={id} {...stylex.props(look.small, look.muted)}>
        {label}
      </label>
      <input
        aria-invalid={wrong}
        autoCapitalize={type === "email" ? "none" : undefined}
        autoComplete="off"
        id={id}
        inputMode={type}
        maxLength={255}
        onChange={({ currentTarget }) => {
          onWrite(currentTarget.value);
        }}
        onKeyDown={({ key, nativeEvent }) => {
          if (key === "Enter" && !nativeEvent.isComposing) {
            onSend();
          }
        }}
        placeholder={placeholder}
        ref={fieldRef}
        spellCheck={type === "text"}
        type="text"
        value={value}
        {...stylex.props(styles.field, wrong && styles.wrong)}
      />
    </div>
  );
};

const Files = ({
  files,
  onRemove,
}: {
  files: readonly File[];
  onRemove: (file: File) => void;
}) => {
  const { t } = useLingui();
  return (
    <AttachmentGroup aria-label={t`Files`} style={styles.files}>
      {files.map((file) => {
        const { name } = file;
        return (
          <Attachment key={name} size="xs">
            <AttachmentMedia type={file.type} />
            <AttachmentContent>
              <AttachmentTitle>{name}</AttachmentTitle>
            </AttachmentContent>
            <AttachmentActions>
              <AttachmentAction
                aria-label={t`Remove ${name}`}
                onClick={() => {
                  onRemove(file);
                }}
              >
                <Icon icon={XIcon} />
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
        );
      })}
    </AttachmentGroup>
  );
};

/** What its work can't do without, offered above the box: prices for a quote, a calendar for a demo. */
const Needs = ({
  starter,
  explains,
  onPick,
  onCalendars,
}: {
  starter: OpenTeammate["starter"];
  /** Says what a price list looks like: one is being chosen, or was no good. */
  explains: boolean;
  onPick: () => void;
  onCalendars: () => void;
}) => {
  const { t } = useLingui();
  const prices = t`Add a price list`;
  return (
    <div {...stylex.props(look.stack, styles.needs, fadeIn)}>
      {starter === "quotes" && explains ? <PriceColumns /> : null}
      {starter === "quotes" ? (
        <Suggestions aria-label={t`Price list`}>
          <Suggestion onClick={onPick} suggestion={prices}>
            <Icon icon={PaperclipIcon} />
            {prices}
          </Suggestion>
        </Suggestions>
      ) : (
        <Suggestions aria-label={t`Calendar`}>
          <Suggestion onClick={onCalendars} suggestion={t`Choose a calendar`}>
            <Icon icon={CalendarIcon} />
            {t`Choose a calendar`}
          </Suggestion>
        </Suggestions>
      )}
    </div>
  );
};

/** Whether times can be asked for, and how that is called for whoever asks. */
const useTimes = ({
  starter,
  calendar,
  offersTimes,
}: Pick<OpenTeammate, "calendar" | "offersTimes" | "starter">) => {
  const { t } = useLingui();
  if (starter !== "demos") {
    return { asks: false, words: "" };
  }
  // Whose calendars those are is not a colleague's to know, nor whether they answer now.
  return calendar === null
    ? { asks: offersTimes, words: t`Suggest times if available` }
    : { asks: calendar === "active", words: t`Suggest times` };
};

/** What is asked is too little or too much to go; undefined when it can. */
const problemWith = ({ to, text }: Begun, name: string): string | undefined => {
  if (!hasWords(text)) {
    return tr`What should ${name} write? Paste the message, or say it in a few words.`;
  }
  if (holdsOtherMail(text)) {
    return tr`This looks like mails from more than one person. Leave only the one to answer.`;
  }
  if (to.trim() === "") {
    return tr`Add the email address it goes to.`;
  }
  if (!isAddress(to.trim())) {
    return tr`This email address isn’t complete yet.`;
  }
  return Array.from(text.trim(), (point) => point).length > 16_000
    ? tr`This is too long. Keep it under 16,000 characters, or add it as a file.`
    : undefined;
};

/** A request as it is written: what there is of it, and what becomes of it. */
const useRequest = ({
  teammate,
  instead,
}: Pick<ComposerProps, "instead" | "teammate">) => {
  const core = useCore();
  const { teammateId, generation, starter, name } = teammate;
  const under = changeOf(instead);
  const [kept, setKept] = useKept<Begun>(under);
  const [problem, setProblem] = useState<string>();
  const begun = kept ?? blank(starter);
  const { files } = begun;
  const { asks: findsTimes } = useTimes(teammate);
  const change = (next: Partial<Begun>) => {
    setKept({ ...begun, ...next });
    setProblem(undefined);
  };
  /** Whether they can go with it. */
  const add = (added: readonly File[]): boolean => {
    const all = withFiles(files, added);
    const why = problemWithFiles(all);
    if (why === undefined) {
      change({ files: all });
    } else {
      setProblem(why);
    }
    return why === undefined;
  };
  /** It is with its teammate now: the box is free, unless more was written in it meanwhile. */
  const over = () => {
    if (keptAs(core, under) === kept) {
      setKept(undefined);
    }
    setProblem(undefined);
  };
  /** Gives it to its teammate; whether it went. */
  const submit = (): boolean => {
    const { to, text, times } = begun;
    const words = text.trim();
    if (words === "") {
      return false;
    }
    const why = problemWith(begun, name);
    if (why !== undefined) {
      setProblem(why);
      return false;
    }
    const subject =
      begun.subject.trim() === "" ? subjectFrom(words) : begun.subject.trim();
    void send(core, {
      teammateId,
      generation,
      to: to.trim().toLowerCase(),
      subject,
      task: words,
      files,
      suggestTimes: findsTimes && times,
      key: crypto.randomUUID(),
    });
    over();
    return true;
  };
  return { begun, problem, change, add, submit };
};

interface ComposerProps {
  teammate: Pick<
    OpenTeammate,
    | "calendar"
    | "generation"
    | "name"
    | "offersTimes"
    | "ownerName"
    | "starter"
    | "teammateId"
  >;
  /** The one before it, which this takes the place of. */
  instead: Before;
  /** Opens the place where its calendars are chosen. */
  onCalendars: () => void;
  onSent: () => void;
}

/** What goes with the words: files, and times where its work has them. */
const Tools = ({
  teammate,
  begun: { times },
  onPick,
  onTimes,
}: Pick<ComposerProps, "teammate"> & {
  begun: Begun;
  onPick: () => void;
  onTimes: (times: boolean) => void;
}) => {
  const { t } = useLingui();
  const { asks, words } = useTimes(teammate);
  const { starter, calendar, ownerName } = teammate;
  // Whoever can choose its calendars is offered that over the box instead.
  const without =
    starter === "demos" && !asks && calendar === null && ownerName !== null;
  return (
    <PromptInputTools>
      <PromptInputButton aria-label={t`Add files`} onClick={onPick}>
        <Icon icon={PaperclipIcon} />
      </PromptInputButton>
      {asks ? (
        <Toggle onPressedChange={onTimes} pressed={times} size="sm">
          <Icon icon={CalendarIcon} />
          {words}
        </Toggle>
      ) : null}
      {without ? (
        <span {...stylex.props(look.tiny, look.muted)}>
          {t`${ownerName} adds the times`}
        </span>
      ) : null}
    </PromptInputTools>
  );
};

export const Composer = ({
  teammate,
  instead,
  onCalendars,
  onSent,
}: ComposerProps) => {
  const { t } = useLingui();
  const { starter, name } = teammate;
  const { begun, problem, change, add, submit } = useRequest({
    teammate,
    instead,
  });
  const [explains, setExplains] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toField = useRef<HTMLInputElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { to, subject, own, text, files } = begun;
  const choosesCalendar = starter === "demos" && teammate.calendar === "none";
  const needs = starter === "quotes" ? files.length === 0 : choosesCalendar;
  useEffect(() => {
    // What was pressed to write it again is gone: its words take the focus.
    words.current?.focus();
  }, []);
  const give = () => {
    if (!submit()) {
      if (!isAddress(to.trim()) && hasWords(text)) {
        toField.current?.focus();
      }
      return;
    }
    // The line it was sent from may go with it: the words hold the focus.
    if (root.current?.contains(document.activeElement) === true) {
      words.current?.focus();
    }
    onSent();
  };
  const hint = t`Paste their message, or say what to write`;
  const pick = () => {
    picker.current?.click();
  };
  const take = (chosen: readonly File[]) => {
    setExplains(!add(chosen));
  };
  return (
    <div ref={root} {...stylex.props(look.stack, styles.root)}>
      {needs ? (
        <Needs
          explains={explains}
          onCalendars={onCalendars}
          onPick={() => {
            setExplains(true);
            pick();
          }}
          starter={starter}
        />
      ) : null}
      <input
        accept={fileKinds}
        aria-label={t`Add files`}
        hidden
        multiple
        onChange={({ currentTarget }) => {
          const chosen = [...(currentTarget.files ?? [])];
          currentTarget.value = "";
          if (chosen.length > 0) {
            take(chosen);
          }
        }}
        ref={picker}
        type="file"
      />
      <PromptInput
        aria-label={t`Give ${name} work`}
        onFiles={(chosen, insert) => {
          insert([]);
          take(chosen);
        }}
        onSubmit={give}
        onValueChange={(value) => {
          const typed = toText(value);
          const read = own.to ? undefined : addressIn(typed);
          change({
            text: typed,
            ...(own.to ? {} : { to: read ?? "" }),
            ...(own.subject ? {} : { subject: subjectFrom(typed) }),
          });
        }}
        style={styles.card}
        value={text === "" ? [] : [text]}
      >
        <PromptInputHeader>
          <div {...stylex.props(styles.lines)}>
            <Line
              fieldRef={toField}
              label={t({ message: "To", context: "an email's field" })}
              onWrite={(value) => {
                change({ to: value, own: { ...own, to: value !== "" } });
              }}
              onSend={() => {
                give();
              }}
              placeholder={t`name@company.com`}
              type="email"
              value={to}
              wrong={problem !== undefined && !isAddress(to.trim())}
            />
            <Line
              label={t`Subject`}
              onWrite={(value) => {
                change({
                  subject: value,
                  own: { ...own, subject: value !== "" },
                });
              }}
              onSend={() => {
                give();
              }}
              placeholder={t`What it is about`}
              type="text"
              value={subject}
              wrong={false}
            />
          </div>
          {files.length === 0 ? null : (
            <Files
              files={files}
              onRemove={(file) => {
                change({ files: files.filter((each) => each !== file) });
              }}
            />
          )}
        </PromptInputHeader>
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={hint}
            placeholder={hint}
            ref={words}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <Tools
            begun={begun}
            onPick={pick}
            onTimes={(next) => {
              change({ times: next });
            }}
            teammate={teammate}
          />
          <span {...stylex.props(styles.send)}>
            <PromptInputSubmit
              aria-label={t`Ask ${name} for a draft`}
              status="ready"
            />
          </span>
        </PromptInputFooter>
        <PromptInputNote>{problem}</PromptInputNote>
      </PromptInput>
    </div>
  );
};
