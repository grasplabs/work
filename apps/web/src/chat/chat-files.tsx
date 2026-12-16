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
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatBytes } from "../format.ts";

// Files attached to a question (grasplabs/prototype's chat attachments):
// each one's card in the box before it is sent, and under the question
// once it is. Core takes the types `chatFileTypes` names; the page checks
// every file the box hands it against them, and says why one stays out
// (use-ask.ts).

const styles = stylex.create({
  // Its cards' widest is read against it, so it never takes its width from them.
  files: { width: "100%" },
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

/** One file's card: its name and size, and, in the box, a way to take it off. */
const FileCard = ({
  file,
  dense,
  onRemove,
}: {
  file: CardFile;
  dense: boolean;
  onRemove?: (id: string) => void;
}) => {
  const { t } = useLingui();
  const { name } = file;
  return (
    <Attachment size={dense ? "xs" : "sm"}>
      <AttachmentMedia type={typeOf(name)} />
      <AttachmentContent>
        <AttachmentTitle>{name}</AttachmentTitle>
        {dense ? null : (
          <AttachmentDescription>
            {formatBytes(file.bytes)}
          </AttachmentDescription>
        )}
      </AttachmentContent>
      {onRemove === undefined ? null : (
        <AttachmentActions>
          <AttachmentAction
            aria-label={t`Remove ${name}`}
            onClick={() => {
              onRemove(file.id);
            }}
          >
            <Icon icon={XIcon} />
          </AttachmentAction>
        </AttachmentActions>
      )}
    </Attachment>
  );
};

/**
 * The cards of a question's files: in the box, each with a way to take it
 * off, one line that scrolls sideways however many there are. `dense` in
 * the box's tray: each its mark and name alone.
 */
export const FileCards = ({
  files,
  align = "start",
  dense = false,
  onRemove,
}: {
  files: readonly CardFile[];
  /** At the end under a question, as its bubble is. */
  align?: "start" | "end";
  dense?: boolean;
  onRemove?: (id: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <AttachmentGroup align={align} aria-label={t`Files`} style={styles.files}>
      {files.map((file) => (
        <FileCard dense={dense} file={file} key={file.id} onRemove={onRemove} />
      ))}
    </AttachmentGroup>
  );
};
