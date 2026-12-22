import {
  chatFilePath,
  chatFileTypes,
  chatFileTypeOf,
  chatPictureTypes,
  fileReference,
  isChatPictureType,
} from "@grasp-os/shared/chat";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@grasp-os/ui/components/attachment";
import { fileMark, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useState } from "react";

import { formatBytes } from "../format.ts";
import { PictureTile } from "./picture-view.tsx";

const styles = stylex.create({
  tray: { width: "100%" },
  // Its pictures over its other files, both flush with the bubble under them.
  sent: {
    display: "grid",
    gap: space["2"],
    width: "100%",
    containerType: "inline-size",
  },
  files: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    // A chip among pictures keeps its own height, at their foot.
    alignItems: "flex-end",
    gap: space["2"],
    margin: 0,
    padding: 0,
  },
  file: {
    display: "flex",
    maxWidth: `min(100%, ${size.attachmentMaxWidth})`,
    color: colors.mutedForeground,
  },
  mark: { width: 14, height: 14, marginInlineStart: space["1"] },
  bytes: { flexShrink: 0 },
});

const pictureByName = (name: string): string | undefined => {
  const dot = name.lastIndexOf(".");
  const extension = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
  if (extension === "jpg") {
    return chatPictureTypes.jpeg;
  }
  return isChatPictureType(extension) ? chatPictureTypes[extension] : undefined;
};

/** A hint for the chip and upload limit. Core verifies the actual image bytes. */
export const pictureType = (file: File): string | undefined =>
  Object.values(chatPictureTypes).find((type) => type === file.type) ??
  pictureByName(file.name);

export const fileMediaType = (name: string): string | undefined => {
  const type = chatFileTypeOf(name);
  return type === undefined ? pictureByName(name) : chatFileTypes[type];
};

/** Removing an inline chip must not join words or turn a mention into an email. */
export const needsFileSpace = (before: string, after: string): boolean =>
  /\S$/u.test(before) && /^\S/u.test(after);

/** Strip one numbered reference per actual card. Leave unrelated bracketed text alone. */
export const bubbleText = (
  text: string,
  files: readonly CardFile[] = []
): string => {
  let words = text;
  for (const index of files.keys()) {
    const marker = fileReference(index);
    const at = words.indexOf(marker);
    if (at === -1) {
      continue;
    }
    const before = words.slice(0, at);
    const after = words.slice(at + marker.length);
    const separator = needsFileSpace(before, after) ? " " : "";
    words =
      before.endsWith(" ") && after.startsWith(" ")
        ? before + after.slice(1)
        : before + separator + after;
  }
  return words === text ? text : words.trim();
};

/** A file as its card shows it. */
export interface CardFile {
  id: string;
  name: string;
  bytes: number;
  /** Its type, as core keeps it (`ChatFile.type`). */
  type?: string;
  /** The file itself, while its question is on its way: core has no copy to show yet. */
  file?: File;
}

const isPicture = ({ type, file }: CardFile): boolean =>
  file === undefined
    ? type !== undefined && isChatPictureType(type)
    : pictureType(file) !== undefined;

/**
 * Reads a picture on its way into a `data:` address: the page's policy shows
 * images of its own origin and `data:` alone, never `blob:`. It stays once
 * `file` is gone, until it is let go.
 */
const useOwnPicture = (file: File | undefined, onError: () => void) => {
  const [url, setUrl] = useState<string>();
  const failed = useEffectEvent(onError);
  useEffect(() => {
    const reader = file === undefined ? undefined : new FileReader();
    if (file !== undefined && reader !== undefined) {
      reader.addEventListener("load", () => {
        if (typeof reader.result === "string") {
          setUrl(reader.result);
        }
      });
      reader.addEventListener("error", failed);
      reader.readAsDataURL(file.slice(0, file.size, pictureType(file)));
    }
    return () => {
      reader?.abort();
    };
  }, [file]);
  return {
    url,
    letGo: () => {
      setUrl(undefined);
    },
  };
};

/** A sent file as a chip: its mark, its name and its size. */
const FileChip = ({ name, bytes }: CardFile) => (
  <Attachment size="xs">
    <Icon icon={fileMark(fileMediaType(name))} style={styles.mark} />
    <AttachmentTitle>{name}</AttachmentTitle>
    <AttachmentDescription style={styles.bytes}>
      {formatBytes(bytes)}
    </AttachmentDescription>
  </Attachment>
);

/**
 * A sent picture as itself: as it was read here until core's copy has loaded,
 * or as any file's chip where it can't be shown. Nothing changes while it is
 * open large: either waits until it is closed.
 */
const SentPicture = ({
  chatId,
  file,
  small,
}: {
  chatId: string;
  file: CardFile;
  small: boolean;
}) => {
  const [failed, setFailed] = useState(false);
  const [viewed, setViewed] = useState(false);
  const fail = () => {
    setFailed(true);
  };
  const [loaded, setLoaded] = useState(false);
  const { url, letGo } = useOwnPicture(file.file, fail);
  if (url !== undefined && loaded && !viewed) {
    letGo();
  }
  return failed && !viewed ? (
    <FileChip {...file} />
  ) : (
    <PictureTile
      kept={file.file === undefined ? chatFilePath(chatId, file.id) : undefined}
      name={file.name}
      onError={fail}
      onKept={() => {
        setLoaded(true);
      }}
      onView={(open, tile) => {
        if (failed && !open) {
          // The tile goes, and the focus it got back with it.
          tile?.closest("li")?.focus();
        }
        setViewed(open);
      }}
      own={url}
      small={small}
    />
  );
};

/**
 * Each file with a key core's copy of it has too, whose ID is another: that
 * takes the place of the one on its way, with nothing drawn anew.
 */
const keyed = (files: readonly CardFile[]) => {
  const seen = new Map<string, number>();
  return files.map((file) => {
    const same = `${file.bytes} ${file.name.trim()}`;
    const nth = seen.get(same) ?? 0;
    seen.set(same, nth + 1);
    return { file, key: `${nth} ${same}` };
  });
};

/** What a question was sent with, over its bubble: its pictures as themselves, then its other files. */
export const FileCards = ({
  chatId,
  files,
}: {
  chatId: string;
  files: readonly CardFile[];
}) => {
  const { t } = useLingui();
  const all = keyed(files);
  const pictures = all.filter(({ file }) => isPicture(file));
  const others = all.filter(({ file }) => !isPicture(file));
  return (
    <div {...stylex.props(styles.sent)}>
      {pictures.length === 0 ? null : (
        <ul aria-label={t`Pictures`} {...stylex.props(styles.files)}>
          {pictures.map(({ file, key }) => (
            <li
              key={key}
              tabIndex={-1}
              {...stylex.props(styles.file, focusRing)}
            >
              <SentPicture
                chatId={chatId}
                file={file}
                small={pictures.length > 1}
              />
            </li>
          ))}
        </ul>
      )}
      {others.length === 0 ? null : (
        <ul aria-label={t`Files`} {...stylex.props(styles.files)}>
          {others.map(({ file, key }) => (
            <li key={key} {...stylex.props(styles.file)}>
              <FileChip {...file} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** The composer's tray scrolls sideways and keeps each file's remove action. */
export const TrayFiles = ({
  files,
  onRemove,
}: {
  files: readonly CardFile[];
  onRemove?: (id: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <AttachmentGroup aria-label={t`Files`} style={styles.tray}>
      {files.map(({ id, name }) => (
        <Attachment key={id} size="xs">
          <AttachmentMedia type={fileMediaType(name)} />
          <AttachmentContent>
            <AttachmentTitle>{name}</AttachmentTitle>
          </AttachmentContent>
          {onRemove === undefined ? null : (
            <AttachmentActions>
              <AttachmentAction
                aria-label={t`Remove ${name}`}
                onClick={() => {
                  onRemove(id);
                }}
              >
                <Icon icon={XIcon} />
              </AttachmentAction>
            </AttachmentActions>
          )}
        </Attachment>
      ))}
    </AttachmentGroup>
  );
};
