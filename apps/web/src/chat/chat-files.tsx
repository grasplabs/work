import { chatFileTypes } from "@grasp-os/shared/chat";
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

/** A file's media type, as core takes it by its extension; none for one it doesn't name. */
const typeOf = (name: string): string | undefined => {
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  return Object.entries(chatFileTypes).find(
    ([known]) => known === extension
  )?.[1];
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
            <Icon icon={fileMark(typeOf(name))} style={styles.mark} />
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
          <AttachmentMedia type={typeOf(name)} />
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
