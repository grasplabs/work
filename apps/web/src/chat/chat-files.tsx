import {
  chatFileTypes,
  chatFileTypeOf,
  chatPictureTypes,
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

import { formatBytes } from "../format.ts";

const styles = stylex.create({
  tray: { width: "100%" },
  sent: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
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

/** These references belong to the question sent to the model. */
export const fileReference = (file: File): string =>
  `[${pictureType(file) === undefined ? "File" : "Image"}: ${file.name}]`;

/** Strip one reference per actual card. Leave unrelated bracketed text alone. */
export const bubbleText = (
  text: string,
  files: readonly CardFile[] = []
): string => {
  let words = text;
  for (const { name } of files) {
    for (const kind of ["Image", "File"]) {
      const marker = `[${kind}: ${name}]`;
      const at = words.indexOf(marker);
      if (at !== -1) {
        const before = words.slice(0, at);
        const after = words.slice(at + marker.length);
        words =
          before.endsWith(" ") && after.startsWith(" ")
            ? before + after.slice(1)
            : before + after;
        break;
      }
    }
  }
  return words === text ? text : words.trim();
};

/** A file as its card shows it. */
export interface CardFile {
  id: string;
  name: string;
  bytes: number;
}

/** Sent files wrap above the bubble, with room for the size beside a shortened name. */
export const FileCards = ({ files }: { files: readonly CardFile[] }) => {
  const { t } = useLingui();
  return (
    <ul aria-label={t`Files`} {...stylex.props(styles.sent)}>
      {files.map(({ id, name, bytes }) => (
        <li key={id} {...stylex.props(styles.file)}>
          <Attachment size="xs">
            <Icon icon={fileMark(fileMediaType(name))} style={styles.mark} />
            <AttachmentTitle>{name}</AttachmentTitle>
            <AttachmentDescription style={styles.bytes}>
              {formatBytes(bytes)}
            </AttachmentDescription>
          </Attachment>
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
