/**
 * The kickoff in an organization's Steps (GRA-1099): bringing in Grasp's
 * first conversation with the sponsor, pasted or as a file, and the
 * sponsor's answers to what it left open. Each goes to the company's own
 * core (src/clients/kickoff.ts), which reads the transcript for the ten
 * things Stephen needs before his first interview. The page shows which of them
 * it brought, and the questions it left; never what was said.
 */

import type {
  AdminKickoffField,
  AdminKickoffView,
  AdminTranscript,
} from "@grasp-os/shared/admin-kickoff";
import type { VisionField } from "@grasp-os/shared/admin/interviews";
import { toBase64 } from "@grasp-os/shared/encoding";
import {
  answerMaxLength,
  isVisionShared,
  kickoffErrors,
  transcriptFileKinds,
  transcriptFileMaxBytes,
  transcriptMaxLength,
} from "@grasp-os/shared/kickoff";
import { interviewLocales } from "@grasp-os/shared/onboarding";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { CircleCheckIcon, CircleHelpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { kickoffFn } from "../clients/kickoff-functions.ts";
import type { KickoffAnswer, KickoffRefusal } from "../clients/kickoff.ts";
import { wordsOf } from "../shared-words.ts";
import { InvalidFieldError, useAction } from "../use-action.ts";
import { Choice } from "./choice.tsx";
import { formatDate } from "./words.ts";

const styles = stylex.create({
  kickoff: { display: "flex", flexDirection: "column", gap: space["6"] },
  // Bringing the transcript in: its fields at a readable width.
  form: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["5"],
  },
  field: { width: "100%", maxWidth: "36rem" },
  transcript: { maxHeight: "20rem" },
  language: { width: "100%", maxWidth: "16rem" },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  // Where the transcript stands, and the way to replace it.
  stands: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  // The ten, each its line and, where it is open or answered, the answer under it.
  fields: { margin: 0, padding: 0, listStyle: "none" },
  fieldRow: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["4"],
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  fieldName: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  mark: { display: "inline-flex", color: colors.mutedForeground },
  // Under the name, as far in as the name stands past its mark, at a readable width.
  under: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    maxWidth: "40rem",
    paddingInlineStart: space["6"],
  },
  answer: { display: "flex", flexDirection: "column", gap: space["2"] },
  keep: { display: "flex", justifyContent: "flex-end" },
});

/** The ten things Stephen needs from the first conversation, by name. */
export const visionWords: Record<VisionField, string> = {
  business: "Business overview in one sentence",
  teams: "Teams and what each does",
  goals: "Two-year goals and why AI now",
  success: "How success is measured (hours or workflows)",
  stakeholders: "Decision-makers, blockers and first contacts",
  pain: "Pain points the sponsor already suspects",
  limits: "Topics Stephen must avoid",
  sensitivities: "Current sensitivities",
  systems: "Main tools and systems",
  languages: "Languages teams work in",
};

/** Core's English for a kickoff code. */
const kickoffWords = wordsOf(kickoffErrors);

/** What staff read when the company's core didn't take it, by why. */
const refusals: Readonly<Record<KickoffRefusal, string>> = {
  not_deployed:
    "This organization’s Grasp isn’t deployed yet or can’t be reached.",
  shut_out:
    "Grasp staff access is turned off for this organization. An organization admin can re-enable it in settings.",
  older_release:
    "This organization is on an older release that only allows Grasp staff during an open support window. Deploy a current release first.",
  refused: "This organization’s Grasp rejected the request.",
  // Core's own, in its English (@grasp-os/shared/kickoff): one wording.
  "kickoff.too_short": kickoffWords("kickoff.too_short"),
  "kickoff.too_long": kickoffWords("kickoff.too_long"),
  "kickoff.unreadable": kickoffWords("kickoff.unreadable"),
  "kickoff.not_read": kickoffWords("kickoff.not_read"),
  "kickoff.invalid": kickoffWords("kickoff.invalid"),
  "kickoff.purged": kickoffWords("kickoff.purged"),
  not_answered:
    "This organization’s Grasp didn’t respond. Try again in a moment.",
};

/** The languages the reading can be written in, as staff pick one. */
const languageWords: Record<InterviewLocale, string> = {
  en: "English",
  nl: "Dutch",
  de: "German",
  fr: "French",
  es: "Spanish",
};

const accept = transcriptFileKinds.map((kind) => `.${kind}`);

/** Says the kickoff's state back once core answered with it. */
type Keep = (kickoff: AdminKickoffView) => void;

/** Why a step failed, as the page says it. */
const Failure = ({ failure }: { failure: string | null }) =>
  failure === null ? null : (
    <Alert appearance="subtle" variant="destructive">
      <AlertDescription>{failure}</AlertDescription>
    </Alert>
  );

/**
 * Asks the company's core, keeping the kickoff it answers with and
 * reading the organization again, so its Steps count what it brought.
 */
const useKickoff = (keep: Keep) => {
  const router = useRouter();
  const action = useAction(refusals);
  const run = async (ask: () => Promise<KickoffAnswer>): Promise<void> => {
    await action.run(async () => {
      const answer = await ask();
      if (answer.kickoff !== null) {
        keep(answer.kickoff);
        await router.invalidate();
      }
      return answer;
    });
  };
  return { busy: action.busy, failure: action.failure, run };
};

/** A file's transcript as core takes it: its name and bytes, in base64. */
const fileTranscript = async (file: File): Promise<AdminTranscript> => {
  if (file.size > transcriptFileMaxBytes) {
    throw new InvalidFieldError("That file is too large for a transcript.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { file: { name: file.name, base64: toBase64(bytes) } };
};

/** What a chosen file waits for, on its row: it goes with the reading, not before. */
const chosenStatus = () => ({ message: "Ready to read" });

/** Brings the transcript in, pasted or as a file, and has Stephen read it. */
const BringIn = ({
  clientId,
  replacing,
  keep,
}: {
  clientId: string;
  replacing: boolean;
  keep: Keep;
}) => {
  const { busy, failure, run } = useKickoff(keep);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [file] = files;
  const [locale, setLocale] = useState<InterviewLocale>("en");
  const bringIn = async (): Promise<void> => {
    await run(async () => {
      const transcript =
        file === undefined ? { text } : await fileTranscript(file);
      const answer = await kickoffFn({
        data: { clientId, ask: { kind: "save", locale, transcript } },
      });
      if (answer.kickoff !== null) {
        setText("");
        setFiles([]);
      }
      return answer;
    });
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void bringIn();
      }}
      {...stylex.props(styles.form)}
    >
      <Field disabled={busy || file !== undefined} style={styles.field}>
        <FieldLabel>Transcript</FieldLabel>
        <Textarea
          maxLength={transcriptMaxLength}
          onValueChange={setText}
          placeholder="Paste the transcript from the kickoff conversation with the sponsor"
          style={styles.transcript}
          value={text}
        />
      </Field>
      <Field disabled={busy} style={styles.field}>
        <FieldLabel>Or upload a file</FieldLabel>
        <FileUpload
          accept={accept}
          description="Accepts .txt, .vtt, .srt or .docx files up to 5 MB."
          getFileStatus={chosenStatus}
          maxFileSize={transcriptFileMaxBytes}
          onValueChange={setFiles}
          value={files}
        />
      </Field>
      <Field disabled={busy} style={styles.language}>
        <FieldLabel>Summary language</FieldLabel>
        <Choice
          items={interviewLocales.map((each) => ({
            value: each,
            label: languageWords[each],
          }))}
          label="Summary language"
          onValueChange={(value) => {
            setLocale(interviewLocales.find((each) => each === value) ?? "en");
          }}
          value={locale}
        />
        <FieldDescription>
          Language Stephen uses for the extracted summary.
        </FieldDescription>
      </Field>
      <Failure failure={failure} />
      <div {...stylex.props(styles.row)}>
        <Button
          disabled={busy || (file === undefined && text.trim() === "")}
          type="submit"
        >
          {replacing ? "Replace and read" : "Read transcript"}
        </Button>
        {busy ? (
          <span {...stylex.props(styles.row)}>
            <Spinner />
            <Text color="muted" size="sm">
              Stephen is reading the transcript. This takes about a minute.
            </Text>
          </span>
        ) : null}
      </div>
    </form>
  );
};

/** The sponsor's answer to what the kickoff left open about one field. */
const Answer = ({
  clientId,
  field,
  keep,
}: {
  clientId: string;
  field: AdminKickoffField;
  keep: Keep;
}) => {
  const shared = isVisionShared(field.field);
  const { busy, failure, run } = useKickoff(keep);
  const [text, setText] = useState(field.answer ?? "");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          async () =>
            await kickoffFn({
              data: {
                clientId,
                ask: { kind: "answer", field: field.field, text },
              },
            })
        );
      }}
      {...stylex.props(styles.answer)}
    >
      <Field disabled={busy}>
        <Textarea
          aria-label={`Sponsor’s answer: ${visionWords[field.field]}`}
          maxLength={answerMaxLength}
          onValueChange={setText}
          placeholder="Enter the sponsor’s answer"
          value={text}
        />
        {shared ? (
          <FieldDescription>
            Part of the company vision: every member will see this answer.
          </FieldDescription>
        ) : null}
      </Field>
      <Failure failure={failure} />
      <div {...stylex.props(styles.keep)}>
        <Button
          disabled={busy || text.trim() === (field.answer ?? "")}
          size="sm"
          type="submit"
          variant="outline"
        >
          Save answer
        </Button>
      </div>
    </form>
  );
};

/** One of the ten: brought, answered, or the question for the sponsor. */
const FieldRow = ({
  clientId,
  field,
  keep,
}: {
  clientId: string;
  field: AdminKickoffField;
  keep: Keep;
}) => {
  const known = field.state !== "open";
  return (
    <li {...stylex.props(styles.fieldRow)}>
      <span {...stylex.props(styles.fieldName)}>
        <span aria-hidden {...stylex.props(styles.mark)}>
          <Icon icon={known ? CircleCheckIcon : CircleHelpIcon} />
        </span>
        <Text size="sm" weight="medium">
          {visionWords[field.field]}
        </Text>
        {known ? null : <Badge variant="warning">Open</Badge>}
      </span>
      {field.state === "said" && field.answer === null ? null : (
        <div {...stylex.props(styles.under)}>
          {field.state === "said" ? null : (
            <Text color="muted" size="sm">
              {field.ask === ""
                ? "Follow up with the sponsor."
                : `Ask the sponsor: ${field.ask}`}
            </Text>
          )}
          <Answer
            clientId={clientId}
            field={field}
            key={field.answer ?? ""}
            keep={keep}
          />
        </div>
      )}
    </li>
  );
};

/**
 * How many of the ten are known, said or answered, and how many are still
 * open: what staff have left to ask the sponsor, in one line.
 */
const TenSummary = ({ fields }: { fields: readonly AdminKickoffField[] }) => {
  const unanswered = fields.filter((field) => field.state === "open").length;
  const known = fields.length - unanswered;
  return (
    <span {...stylex.props(styles.row)}>
      <Text size="sm" weight="medium">
        {`${known} of ${fields.length} known`}
      </Text>
      {unanswered === 0 ? (
        <Badge variant="success">Nothing left to ask</Badge>
      ) : (
        <Badge variant="warning">{`${unanswered} left to ask the sponsor`}</Badge>
      )}
    </span>
  );
};

/** When the transcript came in, and from where. */
const broughtWords = (transcript: AdminKickoffView["transcript"]): string => {
  if (transcript === null) {
    return "No transcript added yet.";
  }
  const at = `${formatDate(transcript.at)}, ${transcript.at.slice(11, 16)}`;
  return transcript.fileName === null
    ? `Pasted on ${at} UTC.`
    : `${transcript.fileName}, uploaded on ${at} UTC.`;
};

/** Client `clientId`'s kickoff as its core answers it, or why it isn't read. Never throws. */
const readKickoff = async (
  clientId: string
): Promise<{ kickoff: AdminKickoffView | null; unread: string | null }> => {
  let answer: KickoffAnswer = { kickoff: null, refused: "not_answered" };
  try {
    answer = await kickoffFn({ data: { clientId, ask: { kind: "read" } } });
  } catch {
    // Said as not answered.
  }
  return {
    kickoff: answer.kickoff,
    unread: answer.refused === null ? null : refusals[answer.refused],
  };
};

/**
 * The kickoff of client `clientId`, read from its core when the step
 * opens: bringing the transcript in, and each of the ten with what it
 * left open and the sponsor's answers. Until its core answered with
 * those, `brought`: the ten as the model counts them.
 */
export const Kickoff = ({
  clientId,
  brought,
}: {
  clientId: string;
  brought: ReactNode;
}) => {
  const [kickoff, setKickoff] = useState<AdminKickoffView | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  // A transcript that is in stays one line until staff ask to replace it.
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    let current = true;
    const read = async (): Promise<void> => {
      const { kickoff: found, unread: why } = await readKickoff(clientId);
      if (current) {
        setKickoff(found);
        setUnread(why);
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [clientId]);
  const broughtIn = kickoff !== null && kickoff.transcript !== null;
  return (
    <div {...stylex.props(styles.kickoff)}>
      <div {...stylex.props(styles.stands)}>
        <Text color="muted" size="sm">
          {kickoff === null
            ? (unread ?? "Loading kickoff status…")
            : broughtWords(kickoff.transcript)}
        </Text>
        {broughtIn && !replacing ? (
          <Button
            onClick={() => {
              setReplacing(true);
            }}
            size="sm"
            variant="outline"
          >
            Replace transcript
          </Button>
        ) : null}
      </div>
      {broughtIn && !replacing ? null : (
        <BringIn
          clientId={clientId}
          keep={(next) => {
            setKickoff(next);
            setReplacing(false);
          }}
          replacing={broughtIn}
        />
      )}
      {kickoff?.read === true ? (
        <>
          <TenSummary fields={kickoff.fields} />
          <ol
            aria-label="Extracted kickoff topics"
            {...stylex.props(styles.fields)}
          >
            {kickoff.fields.map((field) => (
              <FieldRow
                clientId={clientId}
                field={field}
                keep={setKickoff}
                key={field.field}
              />
            ))}
          </ol>
        </>
      ) : (
        brought
      )}
    </div>
  );
};
