// FileUpload: a place in a form to drop or choose files, and the list of what was chosen, on UI SDK's
// File Input. Files are checked as they arrive (their type, their size, how many), and one that is
// refused is named with the reason. Given `onUpload`, each file is sent at once and its row shows how
// far it is, that it is done, or that it failed, with Try again. Without it, the files go with the
// form.
//
//   <Field name="files">
//     <FieldLabel>Contracts</FieldLabel>
//     <FileUpload multiple accept={[".pdf"]} maxFileSize={10_000_000} onUpload={send} />
//   </Field>
//
// The dropzone is a tinted ground with the system's edge, no dashed line. It works by keyboard (its
// button opens the picker; the arrow keys move through the list, Delete removes), and without
// script as a plain file input. Each file sent, not sent or refused is said once, politely. Every
// value is a token. A caller may set layout only (the `style` prop).
"use client";

import * as stylex from "@stylexjs/stylex";
import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
  formatFileSize,
} from "@ui-sdk/react/file-input";
import type { FileInputValueChangeDetails } from "@ui-sdk/react/file-input";
import { useEffect, useId, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";

import { useI18n, useLocale } from "../lib/i18n";
import type { I18nCatalog } from "../lib/i18n";
import { FileIcon, Icon, UploadIcon, XIcon, fileMark } from "../lib/icons";
import type { IconData } from "../lib/icons";
import {
  fadeIn,
  focusRing,
  focusRingText,
  tapTarget,
  visuallyHidden,
} from "../lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "../lib/tokens.stylex";
import { className } from "../lib/utils";
import type { LayoutStyle } from "../lib/utils";
import { iconVars, motionVars } from "../lib/vars.stylex";
import { Button } from "./button";
import { useFieldControl } from "./field";
import {
  fieldWiringOf,
  namesOf,
  nativeInputOf,
  outOfUse,
  useFormReset,
  useHandover,
} from "./file-upload-handover";
import { Progress } from "./progress";
import { Spinner } from "./spinner";

type Words = I18nCatalog["fileUpload"];

/** What the host says of a sent file, in place of "Uploaded": what it is doing with it. */
export interface FileUploadStatus {
  /** One short line ("Reading the text", "Ready", "Could not read"). */
  message: string;
  /**
   * `destructive` when it failed, in the destructive colour; otherwise muted.
   * @default "default"
   */
  variant?: "default" | "destructive";
  /** Still at work on it: a small turning mark before the line. */
  loading?: boolean;
}

/** Something to do with a sent file, at its row's end before Remove: Open, Download. */
export interface FileUploadAction {
  /** Its words, a verb ("Open", "Download"). */
  label: string;
  /** An icon; with one, the button is the icon alone, named by `label`. */
  icon?: IconData;
  /** Where it goes: the button is a link. */
  href?: string;
  /** What it does, for a button that is not a link. */
  onClick?: () => void;
}

/** Every prop a FileUpload takes. */
export interface FileUploadProps {
  /**
   * More than one file. Without it, a new file takes the place of the one there.
   * @default false
   */
  multiple?: boolean;
  /** The files it takes: MIME types, wildcards and endings, as `["image/*", ".pdf"]`. Any file without it. */
  accept?: string | readonly string[];
  /** The largest file it takes, in bytes. */
  maxFileSize?: number;
  /** The most files it takes. */
  maxFiles?: number;
  /**
   * What it takes, in words, said under the dropzone and with its button: "PDF or PNG, up to 10 MB".
   * @default `accept` and `maxFileSize` in the I18nProvider's `fileUpload.limits`
   */
  description?: string;
  /**
   * Sends one file. Call `progress` with 0 to 1 as it goes; throw, or reject, when it fails. Each
   * file is sent as it arrives; Try again sends it again. With it, the files are not sent with the
   * form as well: send what `onUpload` gave back. Without it, the files go with the form.
   */
  onUpload?: (
    file: File,
    progress: (done: number) => void,
    signal: AbortSignal
  ) => Promise<void>;
  /** The files, to keep them yourself; pass it with `onValueChange`. */
  value?: File[];
  /** Runs with the files whenever one is added or taken away. */
  onValueChange?: (files: File[]) => void;
  /** The name the files are sent under in a form. Inside a Field, the Field's `name` serves. */
  name?: string;
  /**
   * A file is needed before the form is sent.
   * @default false
   */
  required?: boolean;
  /**
   * Out of use.
   * @default false
   */
  disabled?: boolean;
  /**
   * What the host does with a file once it is sent (or chosen, without `onUpload`), said on its row
   * in place of "Uploaded": reading it, ready, could not read. The list is then the only list of
   * the files; nothing need be drawn again below it.
   */
  getFileStatus?: (file: File) => FileUploadStatus | undefined;
  /** What can be done with a sent file, at its row's end before Remove: Open, Download. */
  getFileActions?: (file: File) => FileUploadAction[];
  /**
   * `dropzone`, a place to drop files, with its button; `button`, the button alone (with an icon),
   * for a card's head, the list drawn below it or in `listContainer`.
   * @default "dropzone"
   */
  variant?: "dropzone" | "button";
  /** With `variant="button"`: where the list of files is drawn, an element of the host's. */
  listContainer?: HTMLElement | null;
  /** Layout only: where it sits and how wide it is. */
  style?: LayoutStyle;
}

interface Sending {
  status: "uploading" | "done" | "failed";
  progress: number;
}

/** The kinds of file it takes, one by one, from `accept` as given. */
const typesOf = (accept: FileUploadProps["accept"]): readonly string[] =>
  (typeof accept === "string" ? accept.split(",") : (accept ?? []))
    .map((type) => type.trim())
    .filter((type) => type !== "");

const FORCED = media.forcedColors;
const HOVER = media.hover;
// What answers a press itself inside the dropzone: a press there never opens the picker too.
const OWN_PRESS =
  "button, a, input, label, select, textarea, [role=button], [role=link], [contenteditable]";

/**
 * A press on the dropzone opens the picker, when it may (its script running, and the zone in use):
 * not a press on something of the zone's own, or one a part inside already took. Whether it is in
 * use is File Input's own word on the zone (`data-disabled`): its `disabled`, or a disabled fieldset
 * round it, which File Input watches. Its drag and drop, its look and this press all read it.
 */
const openFromZone = (
  event: MouseEvent<HTMLElement>,
  mounted: boolean,
  files: { open: () => unknown }
) => {
  if (
    mounted &&
    !Object.hasOwn(event.currentTarget.dataset, "disabled") &&
    !event.defaultPrevented &&
    event.target instanceof Element &&
    event.target.closest(OWN_PRESS) === null
  ) {
    files.open();
  }
};

const styles = stylex.create({
  // The room a page gives the upload (a height, a share of a flex line, a minHeight) is the whole
  // upload's; nothing of it is handed down. Its parts stand in a column, each at its own height: the
  // dropzone takes the room left over, never less than its own content, and the button, the list
  // and the refusals stay their own height, so the button form packs at the top by itself.
  root: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    flexDirection: "column",
    rowGap: space[3],
    minWidth: 0,
    fontFamily: font.sans,
  },
  // UI SDK's own root holds the dropzone (or the button) and the list: the same room between them.
  inner: {
    display: "flex",
    flexDirection: "column",
    rowGap: space[2],
    minWidth: 0,
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
  },
  // With a dropzone it takes the upload's room left over, for its dropzone to take.
  innerFills: { flexGrow: 1 },
  // The dropzone: a soft tint with the system's edge. Files over it deepen the tint; a file it will
  // not take turns the edge red.
  zone: {
    position: "relative",
    display: "grid",
    justifyItems: "center",
    // The room left over is its own, never less than its content: made taller, it keeps its icon
    // and line together in its middle.
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: "auto",
    alignContent: "center",
    rowGap: space[2],
    boxSizing: "border-box",
    minWidth: 0,
    paddingBlock: space[6],
    paddingInline: space[4],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    // The whole zone opens the picker: under a pointer it answers as anything pressable does, its
    // edge a step deeper. Its fill stays main's: a deeper fill of the kit's tokens would lower its
    // words' contrast under 4.5:1 (subtle words in pine). Files over it deepen its fill and edge as
    // before, and one it will not take turns the edge red. The hover is left out while files are
    // over it, so it never covers them. Out of use (its own `disabled`, its Field's, or a disabled
    // fieldset round it, both File Input's `data-disabled`) it answers nothing. In forced colours,
    // where fills and shadows go, its edge is an outline: the system's text colour, and its highlight,
    // stronger, while files are over it.
    cursor: { default: "pointer", ":is([data-disabled])": "not-allowed" },
    // Its ground stays solid in every state: the drag's tint is laid over it, so nothing behind the
    // zone shows through. Its edge is drawn inside it in every state, so it never grows past the
    // zone's box or is cut off by a parent that clips.
    backgroundColor: colors.muted,
    backgroundImage: {
      default: "none",
      ":is([data-dragging])": `linear-gradient(${colors.accentActive}, ${colors.accentActive})`,
    },
    boxShadow: {
      default: `inset 0 0 0 ${size.hairline} ${colors.borderStrongColor}`,
      ":hover:not([data-disabled], [data-dragging], [data-drag-reject])": {
        default: null,
        [HOVER]: `inset 0 0 0 ${size.hairline} ${colors.inputBorderHover}`,
      },
      ":is([data-dragging]):not([data-drag-reject])": `inset 0 0 0 ${size.hairline} ${colors.inputBorderHover}`,
      ":is([data-drag-reject])": `inset 0 0 0 ${size.hairline} ${colors.destructiveBorder}`,
    },
    outline: {
      default: "none",
      [FORCED]: {
        default: "1px solid CanvasText",
        ":is([data-dragging])": "2px solid Highlight",
      },
    },
    textAlign: "center",
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    transitionProperty: "box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The button form: the button, with the browser's own input over it until the script runs.
  buttonBox: {
    position: "relative",
    display: "inline-flex",
    // Its own width at the start of the line, its own height.
    alignSelf: "flex-start",
    flexGrow: 0,
    flexShrink: 0,
  },
  zoneIcon: {
    display: "inline-flex",
    color: colors.mutedForeground,
  },
  zoneLine: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: space[1],
  },
  // In the dropzone the picker opens from words in its line, underlined as a link in a sentence,
  // not from a button: the dropzone is already the place to act.
  choose: {
    // Holds its finger's room (tapTarget).
    position: "relative",
    padding: 0,
    margin: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    // Out of use in forced colours: the system's grey, as a disabled button is drawn there.
    color: {
      default: "inherit",
      ":disabled": { default: null, [FORCED]: "GrayText" },
    },
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: "inherit",
    lineHeight: "inherit",
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    textDecorationLine: "underline",
    textDecorationThickness: size.linkUnderlineWidth,
    textUnderlineOffset: size.linkUnderlineOffset,
    textDecorationColor: {
      default: colors.linkUnderline,
      ":hover:not(:disabled)": {
        default: null,
        [HOVER]: "currentColor",
        [FORCED]: "LinkText",
      },
      ":disabled": { default: null, [FORCED]: "GrayText" },
      [FORCED]: "LinkText",
    },
    transitionProperty: "text-decoration-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    // Out of use: dimmed as a disabled Button is, with no light under a pointer.
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    opacity: { default: null, ":disabled": size.opacityDisabled },
  },
  description: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.subtleForeground,
  },
  // The files: one row each, its name, its size or where its sending is, and its actions. With no
  // files it takes no row, so no gap stands between the dropzone and the field's description.
  list: {
    display: { default: "grid", ":empty": "none" },
    flexGrow: 0,
    flexShrink: 0,
    rowGap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space[3],
    rowGap: space[1],
    minWidth: 0,
    paddingBlock: space[2],
    paddingInline: space[3],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    // A border that only forced colours show: the focus ring keeps the outline to itself.
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
  },
  fileIcon: {
    display: "inline-flex",
    color: colors.mutedForeground,
  },
  words: {
    display: "grid",
    minWidth: 0,
  },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  meta: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[1],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  failed: {
    color: colors.destructive,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
  },
  // How far a file has gone: a thin bar under its row.
  progress: {
    gridColumn: "1 / -1",
    display: "flex",
  },
  errors: {
    display: "grid",
    flexGrow: 0,
    flexShrink: 0,
    rowGap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.destructive,
    // A file's name too long for its line still breaks, as FieldError's words do.
    overflowWrap: "anywhere",
  },
});

// UI SDK's root in each form: with a dropzone it takes the room left over, for the dropzone.
const innerOf = { dropzone: styles.innerFills, button: null };

// One upload, start to end: `sent` once it resolves, `failed` once it rejects.
const runUpload = async (job: {
  start: () => Promise<void>;
  sent: () => void;
  failed: () => void;
}) => {
  try {
    await job.start();
  } catch {
    job.failed();
    return;
  }
  job.sent();
};

// The line under a file's name: how far it is sent, that it was, that it failed, or its size.
const metaLine = (
  file: File,
  state: Sending | undefined,
  words: Words,
  told: FileUploadStatus | undefined,
  locale: string | undefined
) => {
  if (state?.status === "uploading") {
    return words.uploading(Math.round(state.progress * 100));
  }
  // Sent (or chosen, with nothing to send): the host's own word on it, when it has one.
  if (told !== undefined && state?.status !== "failed") {
    return told.message;
  }
  if (state?.status === "done") {
    return words.doneLine(formatFileSize(file.size, locale));
  }
  if (state?.status === "failed") {
    return words.error;
  }
  return formatFileSize(file.size, locale);
};

/** One thing to do with a sent file: a ghost button, or a link; with an icon, the icon alone. */
const RowAction = ({ action }: { action: FileUploadAction }) => {
  const iconOnly = action.icon !== undefined;
  const inside = iconOnly ? (
    <Icon icon={action.icon ?? FileIcon} />
  ) : (
    action.label
  );
  const look = iconOnly
    ? ({ size: "icon-sm", "aria-label": action.label } as const)
    : ({ size: "sm" } as const);
  if (action.href !== undefined) {
    return (
      <Button variant="ghost" {...look} asChild>
        <a href={action.href}>{inside}</a>
      </Button>
    );
  }
  const handleClick = action.onClick;
  return (
    <Button variant="ghost" {...look} onClick={handleClick}>
      {inside}
    </Button>
  );
};

/**
 * What opens the picker, a button beside the list or underlined words in the dropzone's line. Until
 * the script runs it is only its look, unseen to the keys and a screen reader, out of use with its
 * upload, and takes none of the Field's wiring: the browser's own input has it then.
 */
const Trigger = ({
  mounted,
  icon,
  describedBy,
  label,
  disabled,
}: {
  mounted: boolean;
  icon: boolean;
  describedBy: string | undefined;
  label: string;
  disabled: boolean | undefined;
}) => {
  const asleep = {
    "aria-hidden": mounted ? undefined : true,
    tabIndex: mounted ? undefined : -1,
    disabled: mounted ? undefined : disabled,
  };
  const look = icon ? (
    <Button
      variant="outline"
      size="sm"
      aria-describedby={describedBy}
      {...asleep}
    >
      <Icon icon={UploadIcon} />
      {label}
    </Button>
  ) : (
    <button
      type="button"
      aria-describedby={describedBy}
      {...asleep}
      {...stylex.props(styles.choose, focusRingText)}
    >
      <span aria-hidden="true" {...stylex.props(tapTarget)} />
      {label}
    </button>
  );
  return mounted ? <FileInputTrigger render={look} /> : look;
};

/** One file's row: its mark, its name and where its sending is, its actions, and its progress. */
const Row = ({
  file,
  state,
  words,
  told,
  actions,
  onRetry,
}: {
  file: File;
  state: Sending | undefined;
  words: Words;
  told: FileUploadStatus | undefined;
  actions: FileUploadAction[];
  onRetry: () => void;
}) => {
  const locale = useLocale();
  const status = state?.status;
  const nameId = useId();
  return (
    <>
      <span aria-hidden="true" {...stylex.props(styles.fileIcon)}>
        <Icon icon={fileMark(file.type === "" ? undefined : file.type)} />
      </span>
      <span {...stylex.props(styles.words)}>
        <span id={nameId} {...stylex.props(styles.name)} title={file.name}>
          {file.name}
        </span>
        <span
          {...stylex.props(
            styles.meta,
            (status === "failed" || told?.variant === "destructive") &&
              styles.failed
          )}
        >
          {told?.loading === true ? <Spinner /> : null}
          {metaLine(file, state, words, told, locale)}
        </span>
      </span>
      <span {...stylex.props(styles.actions)}>
        {status === "failed" ? (
          <Button
            variant="ghost"
            size="sm"
            // Try again for this file: its name describes the button, so each one is told apart.
            aria-describedby={nameId}
            onClick={(event: MouseEvent<HTMLElement>) => {
              // Try again goes as the file is sent again: focus stays on its row.
              event.currentTarget
                .closest<HTMLElement>("[data-slot=file-input-item]")
                ?.focus();
              onRetry();
            }}
          >
            {words.retry}
          </Button>
        ) : null}
        {actions.map((action) => (
          <RowAction key={action.label} action={action} />
        ))}
        <FileInputItemRemove
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={words.remove(file.name)}
            >
              <Icon icon={XIcon} />
            </Button>
          }
        />
      </span>
      {status === "uploading" ? (
        <span {...stylex.props(styles.progress)}>
          <Progress
            aria-label={words.uploadingName(file.name)}
            value={Math.round((state?.progress ?? 0) * 100)}
            size="sm"
          />
        </span>
      ) : null}
    </>
  );
};

/** What the upload takes, in words: the page's own, or its kinds and size, or nothing. */
const limitsOf = ({
  description,
  accept,
  maxFileSize,
  words,
  locale,
}: {
  description: string | undefined;
  accept: FileUploadProps["accept"];
  maxFileSize: number | undefined;
  words: Words;
  locale: string | undefined;
}) => {
  const types = typesOf(accept);
  if (description !== undefined) {
    return description;
  }
  return types.length > 0 || maxFileSize !== undefined
    ? words.limits(
        types,
        maxFileSize === undefined
          ? undefined
          : formatFileSize(maxFileSize, locale)
      )
    : undefined;
};

/** The files sent, failed or on their way, and how to send one, stopping what a removed one runs. */
const useSending = (
  onUpload: FileUploadProps["onUpload"],
  words: Words,
  say: (line: string) => void
) => {
  const [sending, setSending] = useState<Map<File, Sending>>(new Map());
  // The upload running for each file, so a removed or replaced one is stopped and its late news dropped.
  const running = useRef(new Map<File, AbortController>());

  useEffect(() => {
    const all = running.current;
    return () => {
      for (const controller of all.values()) {
        controller.abort();
      }
    };
  }, []);

  const send = (file: File) => {
    if (!onUpload) {
      return;
    }
    running.current.get(file)?.abort();
    const controller = new AbortController();
    running.current.set(file, controller);
    // Only the upload that is current for a file may change its row.
    const set = (next: Partial<Sending>) => {
      if (running.current.get(file) !== controller) {
        return;
      }
      setSending((all) =>
        new Map(all).set(file, {
          ...(all.get(file) ?? { status: "uploading", progress: 0 }),
          ...next,
        })
      );
    };
    set({ status: "uploading", progress: 0 });
    void runUpload({
      start: async () => {
        await onUpload(
          file,
          (done) => {
            set({ progress: Math.min(1, Math.max(0, done)) });
          },
          controller.signal
        );
      },
      sent: () => {
        set({ status: "done", progress: 1 });
        if (running.current.get(file) === controller) {
          say(words.sent(file.name));
        }
      },
      failed: () => {
        if (controller.signal.aborted) {
          return;
        }
        set({ status: "failed" });
        if (running.current.get(file) === controller) {
          say(words.notSent(file.name));
        }
      },
    });
  };

  const drop = (removed: File[]) => {
    for (const file of removed) {
      running.current.get(file)?.abort();
      running.current.delete(file);
    }
    if (removed.length > 0) {
      setSending((all) => {
        const kept = new Map(all);
        for (const file of removed) {
          kept.delete(file);
        }
        return kept;
      });
    }
  };

  return { sending, send, drop };
};

export const FileUpload = ({
  multiple = false,
  accept,
  maxFileSize,
  maxFiles,
  description,
  onUpload,
  value,
  onValueChange,
  name,
  required,
  disabled,
  getFileStatus,
  getFileActions,
  variant = "dropzone",
  listContainer,
  style,
}: FileUploadProps) => {
  const words = useI18n().fileUpload;
  const locale = useLocale();
  const [errors, setErrors] = useState<string[]>([]);
  // One quiet place for what a screen reader hears: each file sent or not, and each refusal.
  const [said, setSaid] = useState("");
  const { sending, send, drop } = useSending(onUpload, words, setSaid);
  // oxlint-disable-next-line react/hook-use-state -- a controller made once, never replaced
  const [files] = useState(createFileInputController);
  const root = useRef<HTMLDivElement>(null);
  const native = useRef<HTMLInputElement>(null);
  // Until the page runs its script, the browser's own file input does the work.
  const mounted = useHandover(native, files, () => {
    files.focus();
  });
  // Its form put back: its refusals go, and what was said of them, though no file was taken to put
  // back; the same refusal again is said again.
  useFormReset(root, () => {
    setErrors([]);
    setSaid("");
  });
  const descriptionId = useId();
  // The name it is sent under, its own or its Field's; and, until the script runs, the Field's
  // wiring for the browser's own input.
  const field = useFieldControl();
  const sentAs = name ?? field?.name;
  const off = outOfUse(disabled, field);
  const names = namesOf({ sentAs, savesItsOwn: Boolean(onUpload), mounted });

  const change = (next: File[], details: FileInputValueChangeDetails) => {
    drop(details.removed);
    for (const file of details.added) {
      send(file);
    }
    if (details.rejected.length === 0) {
      setErrors([]);
    }
    onValueChange?.(next);
  };

  // Refusals come here even when no file was taken, so a drop of only refused files still says why.
  const reject = (rejected: { file: File; reasons: string[] }[]) => {
    const lines = rejected.map((rejection) =>
      words.refused(rejection.file.name, rejection.reasons[0] ?? "")
    );
    setErrors(lines);
    setSaid(lines.join(" "));
  };

  const limits = limitsOf({ description, accept, maxFileSize, words, locale });
  const hasLimits = limits !== undefined && limits !== "";
  // Its limits describe Choose files, and the browser's own input before it.
  const limitsId = hasLimits ? descriptionId : undefined;
  const fallback = mounted ? null : (
    <input
      ref={native}
      {...nativeInputOf({
        slot: "file-upload-input",
        wiring: fieldWiringOf({ field, describedBy: limitsId }),
        "aria-label": words.select,
        name: names.native,
        accept,
        multiple,
        required,
        disabled: off,
      })}
    />
  );
  const trigger = (icon: boolean) => (
    <Trigger
      mounted={mounted}
      icon={icon}
      describedBy={limitsId}
      label={words.select}
      disabled={off}
    />
  );

  const list = (
    <FileInputList aria-label={words.files} {...stylex.props(styles.list)}>
      <FileInputItem {...stylex.props(styles.item, fadeIn, focusRing)}>
        {({ file }: { file: File }) => {
          const state = sending.get(file);
          // The host's word on a file it has (sent, or chosen with nothing to send), and its actions.
          const settled =
            state?.status === "done" ||
            (onUpload === undefined && state === undefined);
          return (
            <Row
              file={file}
              state={state}
              words={words}
              told={settled ? getFileStatus?.(file) : undefined}
              actions={settled ? (getFileActions?.(file) ?? []) : []}
              onRetry={() => {
                send(file);
              }}
            />
          );
        }}
      </FileInputItem>
    </FileInputList>
  );

  return (
    <div
      ref={root}
      data-slot="file-upload"
      {...stylex.props(styles.root, style)}
    >
      <FileInput
        multiple={multiple}
        accept={accept}
        maxSize={maxFileSize}
        maxFiles={maxFiles}
        // Until the script runs, the browser's own input alone carries `required`.
        name={names.live}
        required={mounted && required}
        disabled={off}
        value={value}
        controller={files}
        onValueChange={change}
        onReject={reject}
        // Refusals are said with their reasons in the live region below.
        announcement={({ reason, added, removed }) => {
          if (reason === "reset") {
            return null;
          }
          if (added.length > 0) {
            return words.added(added.length);
          }
          return removed.length > 0
            ? words.removed(removed.map((file) => file.name))
            : null;
        }}
        {...stylex.props(styles.inner, innerOf[variant])}
      >
        {variant === "button" ? (
          <span {...stylex.props(styles.buttonBox)}>
            {fallback}
            {trigger(true)}
            {hasLimits ? (
              <span id={descriptionId} {...stylex.props(visuallyHidden)}>
                {limits}
              </span>
            ) : null}
          </span>
        ) : (
          <FileInputDropzone
            className={className(styles.zone)}
            // A press anywhere on the zone opens the picker, as its words do; a press on
            // something of its own (Choose files, a link, a field) does only that, and so does one
            // a part inside already took.
            onClick={(event: MouseEvent<HTMLElement>) => {
              openFromZone(event, mounted, files);
            }}
          >
            {fallback}
            <span aria-hidden="true" {...stylex.props(styles.zoneIcon)}>
              <Icon icon={UploadIcon} />
            </span>
            <span {...stylex.props(styles.zoneLine)}>
              <span>{words.drop}</span>
              {trigger(false)}
            </span>
            {hasLimits ? (
              <p id={descriptionId} {...stylex.props(styles.description)}>
                {limits}
              </p>
            ) : null}
          </FileInputDropzone>
        )}
        {/* The button form draws its list where the host puts it (a card's body); the context goes along. */}
        {variant === "button" && listContainer
          ? createPortal(list, listContainer)
          : list}
      </FileInput>
      {errors.length > 0 ? (
        <ul data-slot="file-upload-errors" {...stylex.props(styles.errors)}>
          {errors.map((line, index) => (
            <li key={`${String(index)}-${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
      <span
        // Not every screen reader treats <output> as a live region; role="status" is.
        role="status"
        data-slot="file-upload-live-region"
        {...stylex.props(visuallyHidden)}
      >
        {said}
      </span>
    </div>
  );
};
