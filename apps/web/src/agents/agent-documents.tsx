import { agentErrors } from "@grasp-os/shared/agent";
import type { Agent, AgentDocument } from "@grasp-os/shared/agents";
import {
  chatFileMaxBytes,
  chatFileTypeOf,
  chatFileTypes,
} from "@grasp-os/shared/chat";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@grasp-os/ui/components/empty";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, FileIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import type { Session } from "../core.ts";
import { formatBytes } from "../format.ts";
import { useHeldDialog } from "../workflows/held-dialog.ts";

// Anyone who can ask the agent may learn what a document says. Show
// that before the drop zone, where each file is sent as it is chosen.

/**
 * A change asked of core, then the page read again; whether it was made.
 * Why it wasn't goes under the page's header, or to `report` (a dialog's
 * own line, where the person is looking).
 */
type Change = (
  action: (session: Session) => Promise<unknown>,
  report?: (why: string) => void
) => Promise<boolean>;

/** The kinds of file core takes, by their extensions. */
const accepted = Object.keys(chatFileTypes).map((extension) => `.${extension}`);

/**
 * Remove, behind a question: a removed document can't be put back without
 * its file. Held open while it is removed; when that fails, the button says
 * so and the question stays.
 */
const RemoveDocument = ({
  file,
  can,
  remove,
}: {
  file: string;
  can: boolean;
  remove: () => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const dialog = useHeldDialog();
  return (
    <AlertDialog onOpenChange={dialog.handleOpenChange} open={dialog.open}>
      <AlertDialogTrigger asChild>
        <Button
          aria-label={t`Remove ${file}`}
          disabled={!can}
          focusableWhenDisabled
          tooltip={can ? undefined : t`Saving…`}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={TrashIcon} />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Remove ${file}?`}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Couldn't remove`}
            onClick={async () => {
              await dialog.hold(async () => {
                if (!(await remove())) {
                  throw new Error("The document wasn't removed.");
                }
              });
            }}
            variant="destructive"
          >
            {t`Remove`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** The rows of `agent`'s documents, and the place to add more. */
export const AgentDocuments = ({
  agent,
  documents,
  editable,
  can,
  change,
}: {
  agent: Agent;
  /** Its documents, the oldest first; undefined where core didn't say. */
  documents: readonly AgentDocument[] | undefined;
  /** Whether the person may change documents at all. */
  editable: boolean;
  /** Whether they may now: not while a change is on its way to core. */
  can: boolean;
  change: Change;
}) => {
  const { t, i18n } = useLingui();
  const { name } = agent;
  // The files on their way or refused; one core kept leaves the list, as
  // it is a document's row now, and the others keep theirs.
  const [files, setFiles] = useState<File[]>([]);
  const added = (at: string): string =>
    new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" }).format(
      new Date(at)
    );
  // One file to core. It throws when core didn't take it, so File upload
  // says so on the file's row; why is said under the page's header.
  const send = async (file: File): Promise<void> => {
    const sent = await change(async (session) => {
      // Refused here as core would, before it is sent at all: a file past
      // what one message to core holds would drop the connection, and
      // every call waiting on it, before core could say why.
      if (chatFileTypeOf(file.name) === undefined) {
        throw agentErrors.create("agent.document_unsupported");
      }
      if (file.size > chatFileMaxBytes) {
        throw agentErrors.create("agent.document_too_large");
      }
      await session.connections.addAgentDocument(agent.id, {
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    });
    if (!sent) {
      throw new Error(t`Not added`);
    }
    setFiles((current) => current.filter((each) => each !== file));
  };
  const editing = editable && documents !== undefined;
  return (
    <>
      <Text
        size="sm"
        color="muted"
      >{t`Files ${name} reads when a question needs them. Anyone who may ask it can learn what they say.`}</Text>
      {editing ? (
        <FileUpload
          accept={accepted}
          disabled={!can}
          description={t`PDF, Word, Excel, Markdown, text, CSV or JSON, up to 10 MB each.`}
          maxFileSize={chatFileMaxBytes}
          multiple
          onUpload={send}
          onValueChange={setFiles}
          value={files}
          variant="dropzone"
        />
      ) : null}
      {documents === undefined ? (
        <Empty size="sm" variant="destructive">
          <EmptyHeader>
            <EmptyMedia />
            <EmptyTitle />
            <EmptyDescription>{t`The documents couldn't be loaded. Reload the page.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {/* Where documents can be added, the button to add them says enough. */}
      {documents?.length === 0 && !editing ? (
        <Empty size="sm">
          <EmptyHeader>
            <EmptyDescription>{t`${name} has no documents.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {documents === undefined || documents.length === 0 ? null : (
        <ItemGroup aria-label={t`Documents`} separated>
          {documents.map((document) => {
            const file = document.name;
            const size = formatBytes(document.bytes);
            const when = added(document.addedAt);
            return (
              <Item key={document.id} size="sm">
                <ItemMedia variant="default">
                  <Icon icon={FileIcon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{file}</ItemTitle>
                  <ItemDescription>{t`${size} · Added ${when}`}</ItemDescription>
                </ItemContent>
                {editable ? (
                  <ItemActions>
                    {/* Asks first: a removed document can't be put back without its file. */}
                    <RemoveDocument
                      can={can}
                      file={file}
                      remove={async () =>
                        await change(async (session) => {
                          await session.connections.removeAgentDocument(
                            agent.id,
                            document.id
                          );
                        })
                      }
                    />
                  </ItemActions>
                ) : null}
              </Item>
            );
          })}
        </ItemGroup>
      )}
    </>
  );
};
