import type { Card, Profile as OpenTeammate } from "@grasp-os/shared/teammates";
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
import { Text } from "@grasp-os/ui/components/text";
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
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { toText } from "@ui-sdk/react/token-input";
import { useEffect, useId, useRef, useState } from "react";
import type { Ref } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { formatList } from "../format.ts";
import { isAddress } from "../home/home-recipients.ts";
import { useCore } from "../use-core.ts";
import {
  blank,
  bound,
  changeOf,
  filesOf,
  isBlank,
  requestTo,
} from "./begun.ts";
import type { Before, Begun } from "./begun.ts";
import type { Thread } from "./draft-words.ts";
import { fileKinds, problemWithFiles, readFiles, withFiles } from "./files.ts";
import { keep, keptAs, ofTeammate, useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { PriceColumns } from "./parts.tsx";
import { filesNamed } from "./price-trouble.ts";
import { hasWords, isFrom, senderOf, subjectFrom } from "./request-words.ts";
import type { Sender } from "./request-words.ts";
import { send, useSending } from "./sending.ts";
import { tellDesks } from "./sync.ts";

// Where a person gives a teammate work, in the box Grasp's chat is written
// in: one line until it is used, then whom the reply goes to and what it is
// about over the words. Both are read from a pasted message where they are
// plain, and stay as the person writes them once they do. What is begun
// here is kept while they go about Grasp, files included.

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

/** Words as they are told apart: no matter how they are spaced, broken into lines or capitalised. */
const bare = (words: string | null): string =>
  (words ?? "").trim().replaceAll(/\s+/gu, " ").toLowerCase();

/** Whether two addresses, subjects or requests are the same, however they were typed. */
const same = (one: string | null, other: string): boolean =>
  bare(one) === bare(other);

/** The name of the mark on a teammate that was just made: its box takes the focus once. */
const freshOne = (teammateId: string): string =>
  ofTeammate(teammateId, "made just now");

/** Has `teammateId`'s box take the focus as its page opens. */
export const beginWith = (core: CoreConnection, teammateId: string): void => {
  keep(core, freshOne(teammateId), true, true);
};

const Line = ({
  label,
  value,
  placeholder,
  wrong,
  type,
  fieldRef,
  onWrite,
  onFocus,
  onSend,
}: {
  label: string;
  value: string;
  placeholder: string;
  wrong: boolean;
  type: "email" | "text";
  fieldRef?: Ref<HTMLInputElement>;
  onWrite: (value: string) => void;
  onFocus?: () => void;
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
        onFocus={onFocus}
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
  onPick,
  onCalendars,
}: {
  starter: OpenTeammate["starter"];
  onPick: () => void;
  onCalendars: () => void;
}) => {
  const { t } = useLingui();
  const prices = t`Add a price list`;
  return (
    <div {...stylex.props(look.stack, styles.needs, fadeIn)}>
      {starter === "quotes" ? <PriceColumns /> : null}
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

/** The open request with these very words, which the files with them may be for. */
interface Twin {
  draftId: string;
  revision: number;
  sources: Card["sources"];
}

/** Offered above the box where the request stands there already, and these are files for it. */
const AlreadyThere = ({
  files,
  onAdd,
  onOpen,
}: {
  files: readonly File[];
  onAdd: () => void;
  onOpen: () => void;
}) => {
  const { t } = useLingui();
  const names = formatList(files.map((file) => file.name));
  return (
    <div {...stylex.props(fadeIn)}>
      <Suggestions aria-label={t`The existing request`}>
        <Suggestion onClick={onAdd} suggestion={t`Add ${names} to it`}>
          <Icon icon={PaperclipIcon} />
          {t`Add ${names} to it`}
        </Suggestion>
        <Suggestion
          onClick={onOpen}
          suggestion={t`Open the existing request`}
        />
      </Suggestions>
    </div>
  );
};

/** Offered above the box where the files are left out, as they were added for another address than the one it goes to now. */
const LeftOut = ({
  files,
  onAdd,
}: {
  files: readonly File[];
  onAdd: (file: File) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(look.stack, styles.needs, fadeIn)}>
      <Text as="p" color="muted" size="sm">
        <Trans>Left out, as they were added for another address:</Trans>
      </Text>
      <Suggestions aria-label={t`Files left out`}>
        {files.map((file) => {
          const { name } = file;
          return (
            <Suggestion
              key={name}
              onClick={() => {
                onAdd(file);
              }}
              suggestion={t`Add ${name} again`}
            >
              <Icon icon={PaperclipIcon} />
              {t`Add ${name} again`}
            </Suggestion>
          );
        })}
      </Suggestions>
    </div>
  );
};

/** Offered above the box where the message seems to be from someone else than whom the person said it goes to. */
const WhichOne = ({
  sender: { address },
  to,
  questionRef,
  onChoose,
}: {
  sender: Sender;
  to: string;
  questionRef: Ref<HTMLDivElement>;
  /** Given nothing, it is an address the person still has to write. */
  onChoose: (to?: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <div
      ref={questionRef}
      tabIndex={-1}
      {...stylex.props(look.stack, styles.needs, fadeIn)}
    >
      <Text as="p" color="muted" size="sm">
        <Trans>
          This message seems to be from someone else. Who gets the reply?
        </Trans>
      </Text>
      <Suggestions aria-label={t`Who gets the reply`}>
        {[address, to].map((each) =>
          each === undefined ? null : (
            <Suggestion key={each} onClick={onChoose} suggestion={each} />
          )
        )}
        {address === undefined ? (
          <Suggestion
            onClick={() => {
              onChoose();
            }}
            suggestion={t`Someone else`}
          />
        ) : null}
      </Suggestions>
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
  if (to.trim() === "") {
    return tr`Add the email address it goes to.`;
  }
  if (!isAddress(to.trim())) {
    return tr`This email address isn’t complete yet.`;
  }
  return Array.from(text.trim(), (point) => point).length > 4000
    ? tr`This is too long. Keep it under 4,000 characters, or add it as a file.`
    : undefined;
};

/** A request as it is written: what there is of it, and what becomes of it. */
const useRequest = ({
  teammate,
  threads,
  instead,
  onOpen,
}: Pick<ComposerProps, "instead" | "onOpen" | "teammate" | "threads">) => {
  const { t } = useLingui();
  const core = useCore();
  const { teammateId, generation, starter, name } = teammate;
  const under =
    instead === undefined ? requestTo(teammateId) : changeOf(instead);
  const [kept, setKept] = useKept<Begun>(under);
  const [problem, setProblem] = useState<string>();
  const [twin, setTwin] = useState<Twin>();
  const begun = kept ?? blank(starter);
  const { along, out } = filesOf(begun);
  const { asks: findsTimes } = useTimes(teammate);
  const change = (next: Partial<Begun>) => {
    const value = { ...begun, ...next };
    const still = isBlank(value) && value.times === blank(starter).times;
    setKept(still && instead === undefined ? undefined : value);
    setProblem(undefined);
    setTwin(undefined);
  };
  const add = (added: readonly File[]) => {
    const all = withFiles(begun.files, added);
    const why = problemWithFiles(filesOf({ ...begun, files: all }).along);
    if (why === undefined) {
      change({ files: bound({ ...begun, files: all }) });
    } else {
      setProblem(why);
    }
  };
  /** It is with its teammate now: the box is free, unless more was written in it meanwhile. */
  const over = () => {
    if (keptAs(core, under) === kept) {
      setKept(undefined);
    }
    setProblem(undefined);
    setTwin(undefined);
  };
  /** The open request these very words made already; none where core can't say. */
  const twinOf = async (subject: string): Promise<Twin | undefined> => {
    const { to, text } = begun;
    const like = threads.find(
      (each) =>
        (each.state === "review" || each.state === "writing") &&
        same(each.contact, to) &&
        same(each.subject, subject)
    );
    if (like === undefined) {
      return undefined;
    }
    const { draftId } = like;
    try {
      const { task, revision, sources } = await core.withSession(
        async (session) =>
          await session.teammates.draft({ teammateId, generation, draftId }),
        undefined,
        { repeatable: true }
      );
      return same(task, text) ? { draftId, revision, sources } : undefined;
    } catch {
      return undefined;
    }
  };
  /** Gives it to its teammate; whether it went. */
  const submit = async (): Promise<boolean> => {
    const { to, text, times } = begun;
    const words = text.trim();
    // Who gets the reply is asked already, above the box.
    if (words === "" || begun.sender !== undefined) {
      return false;
    }
    const why = problemWith(begun, name);
    if (why !== undefined) {
      setProblem(why);
      return false;
    }
    const subject =
      begun.subject.trim() === "" ? subjectFrom(words) : begun.subject.trim();
    if (along.length > 0 && twin === undefined) {
      const found = await twinOf(subject);
      if (found !== undefined) {
        setTwin(found);
        setProblem(
          t`${name} already has this request. Send again to ask for another one.`
        );
        return false;
      }
    }
    void send(core, {
      teammateId,
      generation,
      to: to.trim().toLowerCase(),
      subject,
      task: words,
      files: along,
      suggestTimes: findsTimes && times,
      key: crypto.randomUUID(),
    });
    over();
    return true;
  };
  /** Gives the files to the request that is there already, which is written again with them. */
  const addToTwin = async () => {
    if (twin === undefined) {
      return;
    }
    const { draftId, revision, sources } = twin;
    try {
      const read = await readFiles(along);
      await core.withSession(
        async (session) =>
          await session.teammates.redraft({
            teammateId,
            generation,
            draftId,
            revision,
            files: read,
            // A newer one in place of its namesake, as in the box.
            removeFiles: filesNamed(
              { sources },
              along.map((file) => file.name)
            ),
          })
      );
    } catch (error) {
      // What was written and added here stays until it went.
      setProblem(changeFailureText(error));
      return;
    }
    over();
    void tellDesks();
    onOpen(draftId);
  };
  return {
    begun,
    along,
    out,
    problem,
    twin,
    change,
    /** Whom it goes to is about to change: the files so far are for whom it went to. */
    bind: () => {
      if (kept !== undefined && kept.files.length > 0) {
        setKept({ ...kept, files: bound(kept) });
      }
    },
    add,
    submit,
    addToTwin,
  };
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
  /** What was asked of it already, as far as the person may know. */
  threads: readonly Thread[];
  /** The one before it, which this takes the place of. */
  instead?: Before;
  /** Opens the place where its calendars are chosen. */
  onCalendars: () => void;
  /** Opens a piece of its work. */
  onOpen: (draftId: string) => void;
  onSent: () => void;
}

/** What goes with the words: files, and times where its work has them. */
const Tools = ({
  teammate,
  begun: { times },
  open,
  onPick,
  onTimes,
}: Pick<ComposerProps, "teammate"> & {
  begun: Begun;
  open: boolean;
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
      {asks && open ? (
        <Toggle onPressedChange={onTimes} pressed={times} size="sm">
          <Icon icon={CalendarIcon} />
          {words}
        </Toggle>
      ) : null}
      {without && open ? (
        <span {...stylex.props(look.tiny, look.muted)}>
          {t`${ownerName} adds the times`}
        </span>
      ) : null}
    </PromptInputTools>
  );
};

export const Composer = ({
  teammate,
  threads,
  instead,
  onCalendars,
  onOpen,
  onSent,
}: ComposerProps) => {
  const { t } = useLingui();
  const core = useCore();
  const { teammateId, starter, name } = teammate;
  const sending = useSending(teammateId);
  const request = useRequest({ teammate, threads, instead, onOpen });
  const { begun, along, out, problem, twin, change, add } = request;
  const [inside, setInside] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toField = useRef<HTMLInputElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const { to, subject, own, text, sender } = begun;
  const changes = instead !== undefined;
  const open = changes || inside || !isBlank(begun);
  /** What its work needs is offered with the box, and before the first piece of work. */
  const offers = open || threads.length + sending.length === 0;
  const choosesCalendar = starter === "demos" && teammate.calendar === "none";
  const needs = starter === "quotes" ? along.length === 0 : choosesCalendar;
  useEffect(() => {
    // What was pressed to write it again is gone: its words take the focus.
    if (changes) {
      words.current?.focus();
      return;
    }
    // Just made, the first thing to do is to give it work.
    if (keptAs(core, freshOne(teammateId)) === true) {
      keep(core, freshOne(teammateId));
      words.current?.focus();
    }
  }, [changes, core, teammateId]);
  const give = async () => {
    const went = await request.submit();
    if (!went) {
      if (sender !== undefined) {
        question.current?.focus();
      } else if (!isAddress(to.trim()) && hasWords(text)) {
        toField.current?.focus();
      }
      return;
    }
    // The line it was sent from may go with it: the words hold the focus.
    if (root.current?.contains(document.activeElement) === true) {
      words.current?.focus();
    }
    // One line again, though the box keeps focus: the next words open it.
    setInside(false);
    onSent();
  };
  const hint = t`Paste their message, or say what to write`;
  const pick = () => {
    picker.current?.click();
  };
  return (
    <div
      onBlur={({ relatedTarget }) => {
        // Focus that goes nowhere (another window, the file picker) leaves it as it is.
        if (
          relatedTarget !== null &&
          root.current?.contains(relatedTarget) !== true
        ) {
          setInside(false);
        }
      }}
      onFocus={() => {
        setInside(true);
      }}
      ref={root}
      {...stylex.props(look.stack, styles.root)}
    >
      {twin === undefined ? null : (
        <AlreadyThere
          files={along}
          onAdd={() => {
            void request.addToTwin();
          }}
          onOpen={() => {
            onOpen(twin.draftId);
          }}
        />
      )}
      {sender === undefined ? null : (
        <WhichOne
          onChoose={(chosen) => {
            change({
              to: chosen ?? "",
              own: { ...own, to: chosen !== undefined },
              sender: undefined,
            });
            (chosen === undefined ? toField : words).current?.focus();
          }}
          questionRef={question}
          sender={sender}
          to={to}
        />
      )}
      {out.length === 0 ? null : (
        <LeftOut
          files={out}
          onAdd={(file) => {
            add([file]);
            words.current?.focus();
          }}
        />
      )}
      {offers && needs && twin === undefined && out.length === 0 ? (
        <Needs onCalendars={onCalendars} onPick={pick} starter={starter} />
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
            add(chosen);
          }
        }}
        ref={picker}
        type="file"
      />
      <PromptInput
        aria-label={t`Give ${name} work`}
        compact={!open}
        onFiles={(chosen, insert) => {
          insert([]);
          add(chosen);
        }}
        onSubmit={give}
        onValueChange={(value) => {
          const typed = toText(value);
          const from = senderOf(typed);
          const isNew = from?.said !== senderOf(text)?.said;
          // Whom the person said it goes to is never changed, nor kept for another's message, unasked.
          const other =
            from === undefined || isFrom(from, to) ? undefined : from;
          change({
            text: typed,
            files: bound(begun),
            ...(own.to
              ? { sender: isNew ? other : sender }
              : { to: from?.address ?? "" }),
            ...(own.subject ? {} : { subject: subjectFrom(typed) }),
          });
        }}
        style={styles.card}
        value={text === "" ? [] : [text]}
      >
        {open ? (
          <PromptInputHeader>
            <div {...stylex.props(styles.lines)}>
              <Line
                fieldRef={toField}
                label={t({ message: "To", context: "an email's field" })}
                onFocus={() => {
                  request.bind();
                }}
                onWrite={(value) => {
                  change({
                    to: value,
                    own: { ...own, to: value !== "" },
                    sender: undefined,
                  });
                }}
                onSend={() => {
                  void give();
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
                  void give();
                }}
                placeholder={t`What it is about`}
                type="text"
                value={subject}
                wrong={false}
              />
            </div>
            {along.length === 0 ? null : (
              <Files
                files={along}
                onRemove={(file) => {
                  change({
                    files: begun.files.filter((each) => each.file !== file),
                  });
                }}
              />
            )}
          </PromptInputHeader>
        ) : null}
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
            open={open}
            teammate={teammate}
          />
          <span {...stylex.props(styles.send)}>
            <PromptInputSubmit aria-label={t`Ask ${name} for a draft`} />
          </span>
        </PromptInputFooter>
        <PromptInputNote>{problem}</PromptInputNote>
      </PromptInput>
    </div>
  );
};
