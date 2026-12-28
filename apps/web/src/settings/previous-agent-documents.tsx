import type { AgentDocument } from "@grasp-os/shared/agents";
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
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import type { Session } from "../core/core.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { useHeldDialog } from "../workflows/held-dialog.ts";
import { SettingsGroup, SettingRow } from "./section.tsx";
import { useAgentChange } from "./use-agent-change.ts";

interface PreviousDocument extends AgentDocument {
  agentId: string;
  agentName: string;
}

export const previousDocuments = async (
  { connections }: Session,
  audience: "company" | "personal"
): Promise<PreviousDocument[]> => {
  const agents =
    audience === "company"
      ? await connections.agents()
      : await connections.ownAgents();
  const lists = await Promise.all(
    agents.map(async ({ id, name }) => {
      const documents = await connections.agentDocuments(id);
      return documents.map((document) => ({
        ...document,
        agentId: id,
        agentName: name,
      }));
    })
  );
  return lists.flat();
};

const DocumentRow = ({
  document: { name: file, id, agentId, agentName },
}: {
  document: PreviousDocument;
}) => {
  const { t } = useLingui();
  const dialog = useHeldDialog();
  const { busy, change, failure } = useAgentChange();
  return (
    <SettingRow
      label={file}
      help={agentName}
      {...(failure === undefined ? {} : { error: failure })}
    >
      <AlertDialog onOpenChange={dialog.handleOpenChange} open={dialog.open}>
        <AlertDialogTrigger asChild>
          <Button
            aria-label={t`Delete ${file}`}
            disabled={busy}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={TrashIcon} />
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Delete ${file}?`}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <Button
              variant="destructive"
              errorText={t`Couldn't delete`}
              onClick={async () => {
                await dialog.hold(async () => {
                  const removed = await change(async (session) => {
                    await session.connections.deleteAgentDocument(agentId, id);
                  });
                  if (!removed) {
                    throw new Error("Document deletion failed.");
                  }
                });
              }}
            >{t`Delete document`}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingRow>
  );
};

export const PreviousAgentDocuments = ({
  read,
}: {
  read: Loaded<PreviousDocument[]>;
}) => {
  const { t } = useLingui();
  if (read.state === "ready" && read.data.length === 0) {
    return null;
  }
  return (
    <SettingsGroup title={t`Previous agent documents`}>
      {read.state === "ready" ? (
        <FieldGroup>
          {read.data.map((document) => (
            <DocumentRow key={document.id} document={document} />
          ))}
        </FieldGroup>
      ) : (
        <NotLoadedState heading="h3" page={read} />
      )}
    </SettingsGroup>
  );
};
