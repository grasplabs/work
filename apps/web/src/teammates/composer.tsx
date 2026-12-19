import type {
  Profile as OpenTeammate,
  Starter,
} from "@grasp-os/shared/teammates";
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
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { toText } from "@ui-sdk/react/token-input";
import { useId, useRef, useState } from "react";
import type { Ref } from "react";

import { formatList } from "../format.ts";
import { isAddress } from "../home/home-recipients.ts";
import { useCore } from "../use-core.ts";
import type { Thread } from "./draft-words.ts";
import { fileKinds, problemWithFiles, readFiles, withFiles } from "./files.ts";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { addressIn, subjectFrom } from "./request-words.ts";
import { send, useSending } from "./sending.ts";

// Where a person gives a teammate work, in the box Grasp's chat is written
// in: one line until it is used, then whom the reply goes to and what it is
// about over the words. Both are read from a pasted message where they are
// plain, and stay as the person writes them once they do. What is begun
// here is kept while they go about Grasp, files included.

const styles = stylex.create({
  root: { gap: space["3"] },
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
    gridTemplateColumns: "4rem minmax(0, 1fr)",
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

/** A request as it is being written. */
interface Begun {
  to: string;
  subject: string;
  /** The person wrote these themselves: what is pasted changes them no more. */
  own: { to: boolean; subject: boolean };
  text: string;
  files: File[];
  times: boolean;
}

const blank = (starter: Starter): Begun => ({
  to: "",
  subject: "",
  own: { to: false, subject: false },
  text: "",
  files: [],
  times: starter === "demos",
});

const isBlank = ({ to, subject, text, files }: Begun): boolean =>
  to === "" && subject === "" && text === "" && files.length === 0;

/** Whether two addresses or subjects are the same, however they were typed. */
const same = (one: string | null, other: string): boolean =>
  (one ?? "").trim().toLowerCase() === other.trim().toLowerCase();

/** The name a request begun for a teammate is kept under. */
export const requestTo = (teammateId: string): string =>
  `request ${teammateId}`;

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
    <AttachmentGroup aria-label={t`Files`}>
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
  last,
  onFiles,
  onPick,
  onCalendars,
}: {
  starter: OpenTeammate["starter"];
  /** The files that went with the last request. */
  last: File[] | undefined;
  onFiles: (files: readonly File[]) => void;
  onPick: () => void;
  onCalendars: () => void;
}) => {
  const { t } = useLingui();
  const again = formatList(last?.map((file) => file.name) ?? []);
  const prices =
    last === undefined ? t`Add a price list` : t`Add another price list`;
  return (
    <div {...stylex.props(fadeIn)}>
      {starter === "quotes" ? (
        <Suggestions aria-label={t`Price list`}>
          {last === undefined ? null : (
            <Suggestion
              onClick={() => {
                onFiles(last);
              }}
              suggestion={t`Use ${again} again`}
            />
          )}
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

export const Composer = ({
  teammate: { teammateId, generation, starter, name, calendar },
  threads,
  onCalendars,
  onSent,
}: {
  teammate: Pick<
    OpenTeammate,
    "calendar" | "generation" | "name" | "starter" | "teammateId"
  >;
  /** What was asked of it already, as far as the person may know. */
  threads: readonly Thread[];
  /** Opens the place where its calendars are chosen. */
  onCalendars: () => void;
  onSent: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const sending = useSending(teammateId);
  const [kept, setKept] = useKept<Begun>(requestTo(teammateId));
  const [last, setLast] = useKept<File[]>(`files ${teammateId}`);
  const [inside, setInside] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** Asked before, said once: the next press sends it all the same. */
  const [twice, setTwice] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toField = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const begun = kept ?? blank(starter);
  const { to, subject, own, text, files, times } = begun;
  const open = inside || !isBlank(begun);
  /** What its work needs is offered with the box, and before the first piece of work. */
  const offers = open || threads.length + sending.length === 0;
  // Whoever can't see its calendars may still ask for times.
  const findsTimes = starter === "demos" && calendar !== "none";
  const needs =
    starter === "quotes"
      ? files.length === 0
      : starter === "demos" && !findsTimes;
  const change = (next: Partial<Begun>) => {
    const value = { ...begun, ...next };
    const still = isBlank(value) && value.times === blank(starter).times;
    setKept(still ? undefined : value);
    setProblem(undefined);
    setTwice(false);
  };
  const add = (added: readonly File[]) => {
    const all = withFiles(files, added);
    const why = problemWithFiles(all);
    if (why === undefined) {
      change({ files: all });
    } else {
      setProblem(why);
    }
  };
  const asked = () =>
    threads.some(
      (each) => same(each.contact, to) && same(each.subject, subject)
    ) ||
    sending.some(
      ({ request }) => same(request.to, to) && same(request.subject, subject)
    );
  const submit = async () => {
    const words = text.trim();
    const about = subject.trim() === "" ? subjectFrom(words) : subject.trim();
    if (words === "") {
      return;
    }
    if (!isAddress(to.trim())) {
      setProblem(
        to.trim() === ""
          ? t`Add the email address it goes to.`
          : t`This email address isn’t complete yet.`
      );
      toField.current?.focus();
      return;
    }
    if (Array.from(words, (point) => point).length > 4000) {
      setProblem(
        t`This is too long. Keep it under 4,000 characters, or add it as a file.`
      );
      return;
    }
    if (!twice && asked()) {
      setTwice(true);
      setProblem(t`${name} already has this one. Send again to ask twice.`);
      return;
    }
    try {
      const request = {
        teammateId,
        generation,
        to: to.trim().toLowerCase(),
        subject: about,
        task: words,
        files: await readFiles(files),
        suggestTimes: findsTimes && times,
        key: crypto.randomUUID(),
      };
      void send(core, {
        key: request.key,
        request,
        at: new Date().toISOString(),
        status: "under way",
      });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return;
    }
    if (files.length > 0) {
      setLast(files, true);
    }
    setKept(undefined);
    setProblem(undefined);
    setTwice(false);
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
      {offers && needs ? (
        <Needs
          last={last}
          onCalendars={onCalendars}
          onFiles={add}
          onPick={pick}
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
        onSubmit={submit}
        onValueChange={(value) => {
          const words = toText(value);
          const read = own.to ? undefined : addressIn(words);
          change({
            text: words,
            ...(own.to ? {} : { to: read ?? "" }),
            ...(own.subject ? {} : { subject: subjectFrom(words) }),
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
                onWrite={(value) => {
                  change({ to: value, own: { ...own, to: value !== "" } });
                }}
                onSend={() => {
                  void submit();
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
                  void submit();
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
        ) : null}
        <PromptInputBody>
          <PromptInputTextarea aria-label={hint} placeholder={hint} />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            <PromptInputButton aria-label={t`Add files`} onClick={pick}>
              <Icon icon={PaperclipIcon} />
            </PromptInputButton>
            {findsTimes && open ? (
              <Toggle
                onPressedChange={(next) => {
                  change({ times: next });
                }}
                pressed={times}
                size="sm"
              >
                <Icon icon={CalendarIcon} />
                {t`Suggest times`}
              </Toggle>
            ) : null}
          </PromptInputTools>
          <span {...stylex.props(styles.send)}>
            <PromptInputSubmit />
          </span>
        </PromptInputFooter>
        <PromptInputNote>{problem}</PromptInputNote>
      </PromptInput>
    </div>
  );
};
