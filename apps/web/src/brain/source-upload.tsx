import type {
  BrainSourceRef,
  BrainUpload,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { uploadErrors, uploadMaxBytes } from "@grasp-os/shared/uploads";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { changeIn, notFound } from "./source-calls.ts";
import type { Read } from "./source-calls.ts";
import {
  ExtractionChoice,
  UploadFilesDialog,
  uploadAccept,
} from "./upload-files-dialog.tsx";
import type { UploadTeam } from "./upload-files-dialog.tsx";

// Files into the Brain: Import files, and what an upload's uploader may do
// to it. What each may do, and what their Delete does, is core's to say
// (`uploadOf`).

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  start: { alignSelf: "flex-start" },
  // The new version's file across the panel, then its button at its own
  // width under it (`start`): the panel is never wide enough for both on
  // one line in every language.
  fields: { display: "flex", flexDirection: "column", gap: space["3"] },
  // What a section of the inspector holds, other than its rows and its
  // text: at the panel's own inset, as the text is.
  cardBody: {
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
});

/**
 * A file as core takes it: its name and its bytes. Refused here, as core
 * would, before reading and sending it all: the size the browser reports
 * only saves the trip. Core checks the bytes that arrive.
 */
const fileOf = async (file: File, extractMemories: boolean) => {
  if (file.size > uploadMaxBytes) {
    throw uploadErrors.create("upload.too_large");
  }
  return {
    name: file.name,
    extractMemories,
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
};

/** Import files open or not, and the files dropped on the page it starts with. */
export interface Importing {
  open: boolean;
  files: readonly File[];
}

/**
 * The page's Upload, in its head (upload-files-dialog.tsx), each file sent
 * to core on the person's session.
 */
export const UploadDialog = ({
  importing,
  teams,
  onImportingChange,
  onUploaded,
}: {
  importing: Importing;
  teams: UploadTeam[];
  onImportingChange: (importing: Importing) => void;
  onUploaded: (source: BrainSourceRef, done: boolean) => void;
}) => {
  const core = useCore();
  return (
    <UploadFilesDialog
      files={importing.files}
      onOpenChange={(open) => {
        onImportingChange({ open, files: [] });
      }}
      onUploaded={onUploaded}
      open={importing.open}
      teams={teams}
      upload={async (file, readers, uploadId, extractMemories) => {
        const answer = await changeIn(
          core,
          async (sources) =>
            await sources.upload(
              await fileOf(file, extractMemories),
              readers,
              uploadId
            )
        );
        if (answer.state === "ready") {
          return { state: "ready", source: answer.data.source };
        }
        return {
          state: "refused",
          message: answer.state === "refused" ? answer.message : "",
        };
      }}
    />
  );
};

/** Who may read an upload, in words. */
const ReadersLine = ({
  readers,
  teams,
}: {
  readers: BrainUploadReaders;
  teams: UploadTeam[];
}) => {
  if (readers.kind === "me") {
    return <Trans>Only you can read this upload.</Trans>;
  }
  if (readers.kind === "everyone") {
    return <Trans>Everyone can read this upload.</Trans>;
  }
  const team = teams.find(({ id }) => id === readers.teamId)?.name;
  return team === undefined ? (
    <Trans>A team can read this upload.</Trans>
  ) : (
    <Trans>Team {team} can read this upload.</Trans>
  );
};

/**
 * What the person may do to an upload, as core says: upload its next
 * version, and delete it: erase it for good, or remove it.
 */
export const UploadActions = ({
  source,
  upload,
  teams,
  onChanged,
  onDeleted,
}: {
  source: BrainSourceRef;
  /** What core says the person may do to it. */
  upload: BrainUpload;
  teams: UploadTeam[];
  onChanged: (source: BrainSourceRef) => void;
  onDeleted: (source: BrainSourceRef) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  // The new version's id, minted for the file and consent and sent again when
  // it is retried, so a retry after a lost answer is the same version.
  const [file, setFile] = useState<{
    chosen: File;
    versionId: string;
    extractMemories: boolean;
  }>();
  const [acting, setActing] = useState<Read<unknown>>();
  // Which action is under way: a new version shows it uploads.
  const [uploading, setUploading] = useState(false);
  const { readers, mayAddVersion, deletes } = upload;
  const busy = acting?.state === "loading";
  // What waits for the other action under way says so; the one under
  // way shows it works.
  let versionWhy: string | undefined;
  if (busy && !uploading) {
    versionWhy = t`This upload is being deleted.`;
  } else if (!busy && file === undefined) {
    versionWhy = t`Choose a file first.`;
  }
  return (
    <div {...stylex.props(styles.stack, styles.cardBody)}>
      <Text size="sm" color="muted">
        <ReadersLine readers={readers} teams={teams} />
      </Text>
      {mayAddVersion ? (
        <form
          {...stylex.props(styles.fields)}
          onSubmit={(event) => {
            event.preventDefault();
            if (file === undefined || busy) {
              return;
            }
            setActing({ state: "loading" });
            setUploading(true);
            void (async () => {
              const answer = await changeIn(
                core,
                async (sources) =>
                  await sources.uploadVersion(
                    source.id,
                    await fileOf(file.chosen, file.extractMemories),
                    file.versionId
                  )
              );
              setUploading(false);
              setActing(answer);
              if (answer.state === "ready") {
                onChanged(source);
              }
            })();
          }}
        >
          <Field>
            <FieldLabel>
              <Trans>New version</Trans>
            </FieldLabel>
            <FileUpload
              accept={uploadAccept}
              onValueChange={([chosen]) => {
                setFile(
                  chosen === undefined
                    ? undefined
                    : {
                        chosen,
                        versionId: crypto.randomUUID(),
                        extractMemories: false,
                      }
                );
              }}
              variant="button"
            />
          </Field>
          {file === undefined ? null : (
            <ExtractionChoice
              checked={file.extractMemories}
              disabled={busy}
              onChange={(extractMemories) => {
                setFile({
                  chosen: file.chosen,
                  extractMemories,
                  versionId: crypto.randomUUID(),
                });
              }}
            >
              <Trans>
                Allow AI to read this file and save facts as memories.
              </Trans>
            </ExtractionChoice>
          )}
          {/* Why it waits shows under it, never over the file chooser above
              or beside it, where a pointer moving to the chooser would rest
              on the tooltip and keep it open. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                style={styles.start}
                disabled={versionWhy !== undefined}
                focusableWhenDisabled
                loadingText={t`Uploading…`}
                status={uploading ? "loading" : "idle"}
                type="submit"
              >
                {t`Upload new version`}
              </Button>
            </TooltipTrigger>
            {versionWhy === undefined ? null : (
              <TooltipContent side="bottom">{versionWhy}</TooltipContent>
            )}
          </Tooltip>
        </form>
      ) : null}
      {deletes === null ? null : (
        <AlertDialog>
          <AlertDialogTrigger asChild style={styles.start}>
            <Button
              aria-label={t`Delete this upload`}
              disabled={uploading}
              focusableWhenDisabled
              size="sm"
              status={busy && !uploading ? "loading" : "idle"}
              tooltip={uploading ? t`A new version is uploading.` : undefined}
              variant="ghost"
            >
              <Icon icon={TrashIcon} />
              {t`Delete`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Delete this upload?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {deletes === "erase"
                  ? t`Every version of it is erased from the Brain for everyone who could read it. This can't be undone. What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.`
                  : t`Nobody can find or read it from then on, you included, and it can't be brought back. The Brain keeps its history until an admin erases it.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel />
              <AlertDialogAction
                // It closes at once and confirms nothing while the delete
                // runs; what goes wrong shows under the actions.
                onClick={() => {
                  setActing({ state: "loading" });
                  void (async () => {
                    const answer = await changeIn(core, async (sources) => {
                      await sources.deleteUpload(source.id);
                    });
                    if (answer.state === "ready") {
                      setActing(undefined);
                      onDeleted(source);
                      return;
                    }
                    if (notFound(answer)) {
                      // Read again: gone, or still there without Delete.
                      setActing(undefined);
                      onChanged(source);
                      return;
                    }
                    setActing(answer);
                  })();
                }}
                variant="destructive"
              >
                {deletes === "erase" ? t`Delete for good` : t`Delete`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {acting?.state === "refused" ? (
        <ErrorText>{acting.message}</ErrorText>
      ) : null}
    </div>
  );
};
