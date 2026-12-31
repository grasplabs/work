import type { BrainSharedUploadPage } from "@grasp-os/shared/brain-sources";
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
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useEffect, useId, useState } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate } from "../format.ts";
import { changeIn, notFound, readFrom } from "./source-calls.ts";
import type { Read } from "./source-calls.ts";

// The page's "…": the shared uploads an admin may erase, removed ones among
// them.

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  start: { alignSelf: "flex-start" },
  // A row's facts, side by side.
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/**
 * For an admin: the uploads shared with a team or everyone, newest first,
 * each by its file's name, who may read it, who uploaded it and when, and
 * when its uploader removed it, never its text, with Erase for good: a
 * shared upload only an admin erases, also one of a team they aren't in,
 * or one removed.
 */
const SharedUploads = ({ onErased }: { onErased: () => void }) => {
  const { t } = useLingui();
  const core = useCore();
  const heading = useId();
  const [listed, setListed] = useState<Read<BrainSharedUploadPage>>({
    state: "loading",
  });
  const [acting, setActing] = useState<Read<unknown>>();
  const [more, setMore] = useState<Read<BrainSharedUploadPage>>();
  useEffect(() => {
    let left = false;
    const read = async (): Promise<void> => {
      const answer = await readFrom(
        core,
        async (sources) => await sources.sharedUploads()
      );
      if (!left) {
        setListed(answer);
      }
    };
    void read();
    return () => {
      left = true;
    };
  }, [core]);
  // The upload being erased, which shows it works; the others wait.
  const [erasing, setErasing] = useState<string>();
  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      <Heading id={heading} level={2} size="2xs">
        <Trans>Shared uploads</Trans>
      </Heading>
      <Text size="sm" color="muted">
        <Trans>
          Uploads shared with a team or everyone, which only an admin can erase.
        </Trans>
      </Text>
      {listed.state === "refused" ? (
        <ErrorText>{listed.message}</ErrorText>
      ) : null}
      {listed.state === "ready" && listed.data.uploads.length === 0 ? (
        <Text size="sm" color="muted">
          <Trans>No uploads are shared with a team or everyone.</Trans>
        </Text>
      ) : null}
      {listed.state === "ready" && listed.data.uploads.length > 0 ? (
        <ItemGroup>
          {listed.data.uploads.map((upload, index) => {
            const { uploaderName, teamName, readers } = upload;
            // Named only for an admin who may read it; else told apart by
            // its team, uploader and the day it was uploaded.
            const { name } = upload;
            const uploaded = formatDate(upload.uploadedAt);
            const removed =
              upload.removedAt === null ? null : formatDate(upload.removedAt);
            const waits = erasing !== undefined && erasing !== upload.source.id;
            let readBy = t`Everyone`;
            if (readers.kind === "team") {
              readBy =
                teamName === null ? t`A deleted team` : t`Team ${teamName}`;
            }
            return (
              <Fragment key={upload.source.id}>
                {index > 0 ? <ItemSeparator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{name ?? t`An upload`}</ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.facts)}>
                        <Badge size="sm" variant="outline">
                          {readBy}
                        </Badge>
                        <span>
                          <Trans>
                            Uploaded by {uploaderName}, {uploaded}
                          </Trans>
                        </span>
                        {removed === null ? null : (
                          <Badge size="sm" variant="secondary">
                            <Trans>Removed by its uploader, {removed}</Trans>
                          </Badge>
                        )}
                      </span>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          aria-label={
                            name === null
                              ? t`Erase this upload for good`
                              : t`Erase ${name} for good`
                          }
                          disabled={waits}
                          focusableWhenDisabled
                          size="sm"
                          status={
                            erasing === upload.source.id ? "loading" : "idle"
                          }
                          tooltip={
                            waits
                              ? t`Another upload is being erased.`
                              : undefined
                          }
                          variant="ghost"
                        >
                          {t`Erase for good`}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {t`Erase this upload for good?`}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {t`Every version of it is erased from the Brain for everyone who could read it. This can't be undone. What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.`}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel />
                          <AlertDialogAction
                            // It closes at once; what goes wrong shows under the list.
                            onClick={() => {
                              setActing(undefined);
                              setErasing(upload.source.id);
                              void (async () => {
                                const answer = await changeIn(
                                  core,
                                  async (sources) => {
                                    await sources.deleteUpload(
                                      upload.source.id
                                    );
                                  }
                                );
                                setErasing(undefined);
                                // Not found: read the lists again, which show what
                                // is there (or that they may no longer list it).
                                if (
                                  answer.state !== "ready" &&
                                  !notFound(answer)
                                ) {
                                  setActing(answer);
                                  return;
                                }
                                onErased();
                              })();
                            }}
                            variant="destructive"
                          >
                            {t`Erase for good`}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </ItemGroup>
      ) : null}
      {acting?.state === "refused" ? (
        <ErrorText>{acting.message}</ErrorText>
      ) : null}
      {more?.state === "refused" ? <ErrorText>{more.message}</ErrorText> : null}
      {listed.state === "ready" && listed.data.next !== null ? (
        <Button
          variant="outline"
          status={more?.state === "loading" ? "loading" : "idle"}
          style={styles.start}
          onClick={() => {
            const { next, uploads } = listed.data;
            setMore({ state: "loading" });
            void (async () => {
              const answer = await readFrom(
                core,
                async (sources) => await sources.sharedUploads(next)
              );
              setMore(answer.state === "refused" ? answer : undefined);
              if (answer.state === "ready") {
                setListed({
                  state: "ready",
                  data: {
                    uploads: [...uploads, ...answer.data.uploads],
                    next: answer.data.next,
                  },
                });
              }
            })();
          }}
          type="button"
        >
          <Trans>Show more</Trans>
        </Button>
      ) : null}
    </section>
  );
};

/** An admin's "…" at the end of the toolbar: the shared uploads, to erase one. */
export const SourcesMore = ({
  listing,
  onErased,
}: {
  /** How often the sources changed: the shared uploads read again on each. */
  listing: number;
  onErased: () => void;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuMore
        aria-label={t`More, sources`}
        items={[
          {
            label: t`Manage shared uploads…`,
            onSelect: () => {
              setOpen(true);
            },
          },
        ]}
      />
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Shared uploads</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>
                Only an admin can erase an upload shared with a team or
                everyone.
              </Trans>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <SharedUploads
              // Read again from the start whenever the sources are (an
              // upload, a new version, a delete), as the shelf is.
              key={`shared-${listing}`}
              onErased={onErased}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
};
