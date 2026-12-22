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
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { formatBytes } from "../format.ts";
import { PictureTile } from "./picture-view.tsx";

const styles = stylex.create({
  tray: { width: "100%" },
  // One under another at the column's end, each flush with the bubble under them.
  sent: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["2"],
    width: "100%",
    containerType: "inline-size",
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
 * images of its own origin and `data:` alone, never `blob:`.
 */
const useOwnPicture = (file: File | undefined, onError: () => void) => {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const reader = new FileReader();
    if (file !== undefined) {
      reader.addEventListener("load", () => {
        if (typeof reader.result === "string") {
          setUrl(reader.result);
        }
      });
      reader.addEventListener("error", onError);
      reader.readAsDataURL(file.slice(0, file.size, pictureType(file)));
    }
    return () => {
      reader.abort();
    };
  }, [file, onError]);
  return url;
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

/** A sent picture as itself; as any file's chip where it can't be shown. */
const SentPicture = ({ chatId, file }: { chatId: string; file: CardFile }) => {
  const [failed, setFailed] = useState(false);
  const fail = () => {
    setFailed(true);
  };
  // Kept once core has its copy, so the picture isn't read again over the network.
  const own = useOwnPicture(file.file, fail);
  const kept =
    file.file === undefined ? chatFilePath(chatId, file.id) : undefined;
  return failed ? (
    <FileChip {...file} />
  ) : (
    <PictureTile name={file.name} onError={fail} src={own ?? kept} />
  );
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
  return (
    <ul aria-label={t`Files`} {...stylex.props(styles.sent)}>
      {files
        .toSorted((a, b) => Number(isPicture(b)) - Number(isPicture(a)))
        .map((file, index) => (
          // By place: core's copy of a file has an ID of its own, and takes the
          // place of the one on its way with nothing drawn anew.
          <li key={index} {...stylex.props(styles.file)}>
            {isPicture(file) ? (
              <SentPicture chatId={chatId} file={file} />
            ) : (
              <FileChip {...file} />
            )}
          </li>
        ))}
    </ul>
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
