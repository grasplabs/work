import type {
  BrainSourceRef,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import {
  uploadExtensionOf,
  uploadMaxBytes,
  uploadTypes,
} from "@grasp-os/shared/uploads";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  BuildingIcon,
  Icon,
  LockIcon,
  PlusIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  fadeIn,
  focusRing,
  focusWithin,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";

import { Why } from "../components/why-tooltip.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { formatBytes } from "../format.ts";
import { SourceMark, sourceFormat } from "./source-card/source-mark.tsx";

// The Sources page's Import files (sources-page.tsx), also opened by files
// dropped anywhere on the page, with them in it: a dialog to drop or choose
// files, each named with its format's mark, its size, and what keeps it
// out (too large, a kind Grasp can't read) before anything is sent; then
// who may read them, as cards of the readers the person may choose (only
// them, everyone, or a team of theirs); then Upload, which sends each file
// in turn. A file core refuses stays listed with its upload's id, so a
// retry after a lost answer is the same upload; the dialog stays open
// while files are sent, and closes once every file is in.

/** A team the person is in. */
export interface UploadTeam {
  id: string;
  name: string;
}

/** What core answered for one file: the source it became, or why not. */
export type UploadAnswer =
  | { state: "ready"; source: BrainSourceRef }
  | { state: "refused"; message: string };

type UploadFile = (
  file: File,
  readers: BrainUploadReaders,
  uploadId: string,
  extractMemories: boolean
) => Promise<UploadAnswer>;

/** The file types an upload into the Brain may be, for the file picker: core's own list. */
export const uploadAccept = Object.keys(uploadTypes)
  .map((extension) => `.${extension}`)
  .join(",");

/** A file waiting to be sent, with the upload's id it is sent and retried under. */
interface Queued {
  file: File;
  uploadId: string;
  /** Why core refused it last, if it did. */
  refused?: string;
}

/** Who may read the files: the choice, and the team when it is a team. */
type Choice = "me" | "everyone" | "team";

/** The formats fanned in the empty dropzone, by a name each would have. */
const fanned = ["a.docx", "a.pdf", "a.xlsx", "a.pptx"].map((title) =>
  sourceFormat({ title, origin: "document" })
);

/** The dropzone's dashed edge. */
const dashed = "1.5px";

/** A white surface's hairline edge. */
const edge = `inset 0 0 0 ${size.hairline} ${colors.border}`;

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    minWidth: 0,
  },
  native: {
    display: "none",
  },
  // The dropzone: a calm tint behind a dashed edge; files over it turn
  // the edge pine and wash it in a little sage.
  zone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["7"],
    paddingInline: space["4"],
    borderWidth: dashed,
    borderStyle: "dashed",
    borderColor: {
      default: colors.borderStrongColor,
      ":hover": { default: null, [media.hover]: colors.mutedForeground },
    },
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    fontFamily: font.sans,
    textAlign: "center",
    cursor: "pointer",
    transitionProperty: "border-color, background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // Out of use while files upload: still a Tab stop, its tooltip saying why.
  off: { cursor: "default", opacity: 0.6 },
  // The narrow strip under the files listed, to drop or choose more.
  strip: {
    flexDirection: "row",
    justifyContent: "center",
    gap: space["2"],
    paddingBlock: space["3"],
    borderRadius: radius.base,
    [iconVars.size]: size.iconSm,
    color: colors.mutedForeground,
  },
  over: {
    borderColor: colors.brandPine,
    backgroundColor: `color-mix(in oklch, ${colors.brandPine} 6%, ${colors.card})`,
  },
  // The four marks, fanned on small sheets of paper.
  fan: {
    display: "flex",
    justifyContent: "center",
    paddingBlock: space["1"],
  },
  sheet: {
    display: "grid",
    placeItems: "center",
    width: "2.5rem",
    height: "3rem",
    marginInline: "-0.25rem",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: `${edge}, ${shadow.sm}`,
  },
  // Each sheet's tilt, from the left; the outer two sit a little lower, as
  // a fan does. Straight under reduced motion.
  tilt0: {
    transform: {
      default: "rotate(-11deg) translateY(4px)",
      [media.reducedMotion]: "none",
    },
  },
  tilt1: {
    transform: { default: "rotate(-4deg)", [media.reducedMotion]: "none" },
  },
  tilt2: {
    transform: { default: "rotate(4deg)", [media.reducedMotion]: "none" },
  },
  tilt3: {
    transform: {
      default: "rotate(11deg) translateY(4px)",
      [media.reducedMotion]: "none",
    },
  },
  lines: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
  },
  lead: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  accent: {
    fontWeight: font.weightMedium,
    color: colors.pine,
  },
  caption: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // The files chosen, one white row each.
  files: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  file: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["1"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: edge,
  },
  fileOut: {
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.destructiveBorder}`,
  },
  fileWords: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  meta: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  problem: {
    color: colors.destructive,
  },
  // Who may read them: a card per choice.
  readers: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  legend: {
    padding: 0,
    marginBottom: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  cards: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(9rem, 1fr))",
    gap: space["2"],
  },
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    padding: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: {
      default: edge,
      ":hover": { default: null, [media.hover]: size.borderStrong },
    },
    cursor: "pointer",
    [iconVars.size]: size.iconSm,
    color: colors.mutedForeground,
    transitionProperty: "box-shadow, background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  cardOn: {
    backgroundColor: `color-mix(in oklch, ${colors.brandPine} 4%, ${colors.card})`,
    boxShadow: {
      default: `inset 0 0 0 ${size.ringWidth} ${colors.brandPine}`,
      ":hover": {
        default: null,
        [media.hover]: `inset 0 0 0 ${size.ringWidth} ${colors.brandPine}`,
      },
    },
    color: colors.pine,
  },
  radio: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  radioOff: { cursor: "default" },
  cardHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  // The radio's mark: a ring, filled pine with a white centre when chosen.
  dot: {
    flexShrink: 0,
    width: "1rem",
    height: "1rem",
    borderRadius: radius.full,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.borderStrongColor}`,
    transitionProperty: "box-shadow, background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  dotOn: {
    backgroundColor: colors.brandPine,
    boxShadow: `inset 0 0 0 0.3rem ${colors.brandPine}, inset 0 0 0 1rem ${colors.card}`,
  },
  cardTitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  cardText: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  team: {
    marginTop: space["1"],
  },
});

/** Why a file can't be sent, before it is: too large, or a kind Grasp can't read. */
const useProblemOf = () => {
  const { t } = useLingui();
  const limit = formatBytes(uploadMaxBytes);
  return (file: File): string | undefined => {
    if (file.size > uploadMaxBytes) {
      return t`Larger than ${limit}`;
    }
    if (uploadExtensionOf(file.name) === undefined) {
      return t`Grasp can't read this kind of file`;
    }
    return undefined;
  };
};

/** One choice of readers, as a card with its radio. */
const ReaderCard = ({
  group,
  icon,
  title,
  text,
  chosen,
  why,
  onChoose,
}: {
  group: string;
  icon: IconData;
  title: string;
  text: string;
  chosen: boolean;
  /** Why it can't be chosen now; left out while it can. */
  why: string | undefined;
  onChoose: () => void;
}) => {
  const id = useId();
  // The radio, the whole card's size, is the control a screen reader is
  // on and the pointer over: its tooltip says why it can't be chosen now,
  // and its description what the choice means, then why.
  const described = why === undefined ? `${id}-text` : `${id}-text ${id}-why`;
  return (
    <label
      {...stylex.props(
        styles.card,
        chosen && styles.cardOn,
        why !== undefined && styles.off,
        focusWithin
      )}
    >
      <Why why={why}>
        <input
          aria-describedby={described}
          aria-disabled={why !== undefined}
          aria-labelledby={`${id}-title`}
          checked={chosen}
          name={group}
          onChange={() => {
            if (why === undefined) {
              onChoose();
            }
          }}
          type="radio"
          {...stylex.props(styles.radio, why !== undefined && styles.radioOff)}
        />
      </Why>
      <span aria-hidden="true" {...stylex.props(styles.cardHead)}>
        <Icon icon={icon} />
        <span {...stylex.props(styles.dot, chosen && styles.dotOn)} />
      </span>
      <span id={`${id}-title`} {...stylex.props(styles.cardTitle)}>
        {title}
      </span>
      <span id={`${id}-text`} {...stylex.props(styles.cardText)}>
        {text}
      </span>
      {why === undefined ? null : (
        <span id={`${id}-why`} {...stylex.props(visuallyHidden)}>
          {why}
        </span>
      )}
    </label>
  );
};

/**
 * The files a drop carries: each file item, never a folder (which a
 * browser may hand on as a File named like one) or a dragged string, so
 * the ordinary files of a mixed drop are kept and the rest left out.
 */
export const droppedFiles = (transfer: Pick<DataTransfer, "items">): File[] =>
  [...transfer.items].flatMap((item) => {
    if (item.kind !== "file" || item.webkitGetAsEntry()?.isDirectory === true) {
      return [];
    }
    const file = item.getAsFile();
    return file === null ? [] : [file];
  });

/** A place to drop files or press to choose them: the empty zone, or the strip under the files. */
const DropZone = ({
  strip,
  why,
  onFiles,
  onBrowse,
  children,
}: {
  strip: boolean;
  /** Why it takes no files now; left out while it does. */
  why: string | undefined;
  onFiles: (files: File[]) => void;
  onBrowse: () => void;
  children: ReactNode;
}) => {
  const [over, setOver] = useState(false);
  const disabled = why !== undefined;
  const holding = (event: DragEvent<HTMLButtonElement>) => {
    if (disabled || !event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  return (
    <Why why={why}>
      <button
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) {
            onBrowse();
          }
        }}
        onDragEnter={holding}
        onDragLeave={(event) => {
          // Only leaving the zone itself, not moving between its parts.
          if (!(
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )) {
            setOver(false);
          }
        }}
        onDragOver={holding}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          if (!disabled) {
            onFiles(droppedFiles(event.dataTransfer));
          }
        }}
        type="button"
        {...stylex.props(
          styles.zone,
          strip && styles.strip,
          over && styles.over,
          disabled && styles.off,
          focusRing
        )}
      >
        {children}
      </button>
    </Why>
  );
};

export const ExtractionChoice = ({
  children,
  checked,
  disabled,
  onChange,
}: {
  children: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) => (
  <Field orientation="horizontal">
    <Checkbox
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => {
        onChange(next === true);
      }}
    />
    <FieldLabel>{children}</FieldLabel>
  </Field>
);

/** The dialog's form: the files, who may read them, and Upload. */
const UploadFilesForm = ({
  dropped,
  teams,
  upload,
  onUploaded,
  onUploading,
}: {
  /** The files it starts with: those dropped on the page. */
  dropped: readonly File[];
  teams: UploadTeam[];
  upload: UploadFile;
  onUploaded: (source: BrainSourceRef, done: boolean) => void;
  onUploading: (uploading: boolean) => void;
}) => {
  const { t } = useLingui();
  const group = useId();
  const picker = useRef<HTMLInputElement>(null);
  const problemOf = useProblemOf();
  const [queued, setQueued] = useState<Queued[]>(() =>
    dropped.map((file) => ({ file, uploadId: crypto.randomUUID() }))
  );
  const [extractMemories, setExtractMemories] = useState(false);
  const [choice, setChoice] = useState<Choice>("me");
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  // Why a control waits: everything holds while the files upload.
  const uploadingWhy = busy ? t`Files are still uploading.` : undefined;
  const sendable = queued.filter(({ file }) => problemOf(file) === undefined);
  const limit = formatBytes(uploadMaxBytes);
  const team = teams.find(({ id }) => id === teamId);
  const readers: BrainUploadReaders =
    choice === "team" && team !== undefined
      ? { kind: "team", teamId: team.id }
      : { kind: choice === "team" ? "me" : choice };

  const add = (files: File[]) => {
    setRefusal(undefined);
    setQueued((before) => [
      ...before,
      ...files.map((file) => ({ file, uploadId: crypto.randomUUID() })),
    ]);
  };
  /** Who may read the files, or what Grasp may do with them, is another now: each is a new upload, as an ID stands for one file sent one way. */
  const anew = () => {
    setRefusal(undefined);
    setQueued((before) =>
      before.map(({ file }) => ({ file, uploadId: crypto.randomUUID() }))
    );
  };
  const choose = (next: Choice) => {
    setChoice(next);
    anew();
  };
  const browse = () => {
    picker.current?.click();
  };

  const send = async () => {
    setBusy(true);
    onUploading(true);
    setRefusal(undefined);
    let last: BrainSourceRef | undefined;
    let refused: string | undefined;
    for (const each of sendable) {
      // Sent one at a time, so a refusal stops the rest and says why.
      // oxlint-disable-next-line no-await-in-loop -- each waits on the one before
      const answer = await upload(
        each.file,
        readers,
        each.uploadId,
        extractMemories
      );
      if (answer.state === "refused") {
        refused = answer.message;
        setQueued((before) =>
          before.map((one) =>
            one.uploadId === each.uploadId
              ? { ...one, refused: answer.message }
              : one
          )
        );
        break;
      }
      last = answer.source;
      setQueued((before) =>
        before.filter((one) => one.uploadId !== each.uploadId)
      );
    }
    setBusy(false);
    onUploading(false);
    if (last !== undefined) {
      onUploaded(last, refused === undefined);
    }
    if (refused !== undefined) {
      setRefusal(refused);
      throw new Error("Not uploaded");
    }
  };

  const count = sendable.length;
  // Upload says it works while it does; with nothing to send, why not.
  const uploadWhy =
    !busy && count === 0 ? t`Add a file Grasp can read.` : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <Trans context="uploading files into the Brain">
            Add to the Brain
          </Trans>
        </DialogTitle>
        <DialogDescription>
          <Trans>
            Grasp reads your files and makes them searchable for whoever you
            share them with.
          </Trans>
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div {...stylex.props(styles.body)}>
          <input
            accept={uploadAccept}
            aria-label={t`Choose files`}
            disabled={busy}
            multiple
            onChange={(event) => {
              add([...(event.currentTarget.files ?? [])]);
              // The same file can be chosen again after it is removed.
              event.currentTarget.value = "";
            }}
            ref={picker}
            tabIndex={-1}
            type="file"
            {...stylex.props(styles.native)}
          />
          {queued.length === 0 ? (
            <DropZone
              onBrowse={browse}
              onFiles={add}
              strip={false}
              why={uploadingWhy}
            >
              <span aria-hidden="true" {...stylex.props(styles.fan)}>
                {fanned.map((format, index) => (
                  <span
                    key={format.id}
                    {...stylex.props(
                      styles.sheet,
                      [styles.tilt0, styles.tilt1, styles.tilt2, styles.tilt3][
                        index
                      ]
                    )}
                  >
                    <SourceMark format={format} />
                  </span>
                ))}
              </span>
              <span {...stylex.props(styles.lines)}>
                <span {...stylex.props(styles.lead)}>
                  <Trans>
                    Drop files here, or{" "}
                    <span {...stylex.props(styles.accent)}>browse</span>
                  </Trans>
                </span>
                <span {...stylex.props(styles.caption)}>
                  <Trans>
                    PDF, Word, Excel, PowerPoint or text, up to {limit}
                  </Trans>
                </span>
              </span>
            </DropZone>
          ) : (
            <div {...stylex.props(styles.body)}>
              <ul
                aria-label={t`Files to upload`}
                {...stylex.props(styles.files)}
              >
                {queued.map(({ file, uploadId, refused }) => {
                  const problem = problemOf(file) ?? refused;
                  const { name } = file;
                  return (
                    <li
                      key={uploadId}
                      {...stylex.props(
                        styles.file,
                        problem !== undefined && styles.fileOut
                      )}
                    >
                      <SourceMark
                        format={sourceFormat({
                          title: file.name,
                          origin: "document",
                        })}
                      />
                      <span {...stylex.props(styles.fileWords)}>
                        <span title={file.name} {...stylex.props(styles.name)}>
                          {file.name}
                        </span>
                        <span {...stylex.props(styles.meta)}>
                          {formatBytes(file.size)}
                          {problem === undefined ? null : (
                            <>
                              {" · "}
                              <span {...stylex.props(styles.problem)}>
                                {problem}
                              </span>
                            </>
                          )}
                        </span>
                      </span>
                      <Button
                        aria-label={t`Remove ${name}`}
                        disabled={busy}
                        focusableWhenDisabled
                        tooltip={uploadingWhy}
                        onClick={() => {
                          setQueued((before) =>
                            before.filter((one) => one.uploadId !== uploadId)
                          );
                        }}
                        size="icon-sm"
                        variant="ghost"
                      >
                        <Icon icon={XIcon} />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <DropZone
                onBrowse={browse}
                onFiles={add}
                strip
                why={uploadingWhy}
              >
                <Icon icon={PlusIcon} />
                <span {...stylex.props(styles.caption)}>
                  <Trans>Drop more files, or add another</Trans>
                </span>
              </DropZone>
            </div>
          )}
          <fieldset {...stylex.props(styles.readers)}>
            <legend {...stylex.props(styles.legend)}>
              <Trans context="a file uploaded into the Brain">
                Who may read it
              </Trans>
            </legend>
            <div {...stylex.props(styles.cards)}>
              <ReaderCard
                chosen={choice === "me"}
                group={group}
                icon={LockIcon}
                onChoose={() => {
                  choose("me");
                }}
                text={t`Private to your own chats`}
                title={t`Only me`}
                why={uploadingWhy}
              />
              <ReaderCard
                chosen={choice === "everyone"}
                group={group}
                icon={BuildingIcon}
                onChoose={() => {
                  choose("everyone");
                }}
                text={t`Anyone in your company`}
                title={t`Everyone`}
                why={uploadingWhy}
              />
              {teams.length === 0 ? null : (
                <ReaderCard
                  chosen={choice === "team"}
                  group={group}
                  icon={UsersIcon}
                  onChoose={() => {
                    choose("team");
                  }}
                  text={t`People in one team`}
                  title={t`A team`}
                  why={uploadingWhy}
                />
              )}
            </div>
            {choice === "team" && teams.length > 0 ? (
              <span {...stylex.props(styles.team, fadeIn)}>
                <Select
                  readOnly={busy}
                  items={teams.map(({ id, name }) => ({
                    value: id,
                    label: name,
                  }))}
                  onValueChange={(value) => {
                    if (value !== null) {
                      setTeamId(value);
                      anew();
                    }
                  }}
                  value={teamId}
                >
                  <SelectTrigger aria-label={t`Team`} tooltip={uploadingWhy}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent />
                </Select>
              </span>
            ) : null}
          </fieldset>
          <ExtractionChoice
            checked={extractMemories}
            disabled={busy}
            onChange={(checked) => {
              setExtractMemories(checked);
              anew();
            }}
          >
            <Trans>
              Allow AI to read the selected files and save facts as memories.
            </Trans>
          </ExtractionChoice>
          <ErrorText>{refusal}</ErrorText>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button
            disabled={busy}
            focusableWhenDisabled
            size="sm"
            tooltip={uploadingWhy}
            variant="outline"
          >
            {t`Cancel`}
          </Button>
        </DialogClose>
        {/* While it uploads the dialog stays open, whatever closes it
            otherwise, so the form keeps the files, their uploads' ids and
            what core answers. */}
        <Button
          disabled={count === 0 || busy}
          focusableWhenDisabled
          tooltip={uploadWhy}
          errorText={t`Couldn't upload`}
          loadingText={t`Uploading…`}
          onClick={send}
        >
          {count > 1
            ? plural(count, { one: "Upload # file", other: "Upload # files" })
            : t`Upload`}
        </Button>
      </DialogFooter>
    </>
  );
};

/**
 * The page's Import files, in its head: the dialog, open while `open`,
 * which starts afresh each time it opens, with `files` (those dropped on
 * the page) in it, and closes once every file is uploaded. `onUploaded`
 * hears of the last file uploaded, and whether every file is in.
 */
export const UploadFilesDialog = ({
  open,
  files,
  teams,
  upload,
  onOpenChange,
  onUploaded,
}: {
  open: boolean;
  files: readonly File[];
  teams: UploadTeam[];
  upload: UploadFile;
  onOpenChange: (open: boolean) => void;
  onUploaded: (source: BrainSourceRef, done: boolean) => void;
}) => {
  const { t } = useLingui();
  const [uploading, setUploading] = useState(false);
  return (
    <Dialog
      onOpenChange={(next, details) => {
        if (!next && uploading) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button>
          <Icon icon={UploadIcon} />
          {t`Import files`}
        </Button>
      </DialogTrigger>
      {/* Focus starts on the dialog itself, so opening it lights no ring
          on a control below; Tab goes on from there. */}
      <DialogContent
        initialFocus="content"
        // Nothing closes it while it uploads: its Cancel says why.
        showCloseButton={!uploading}
      >
        <UploadFilesForm
          dropped={files}
          onUploaded={(source, done) => {
            if (done) {
              onOpenChange(false);
            }
            onUploaded(source, done);
          }}
          onUploading={setUploading}
          teams={teams}
          upload={upload}
        />
      </DialogContent>
    </Dialog>
  );
};
