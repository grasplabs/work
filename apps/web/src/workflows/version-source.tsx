import type {
  WorkflowResourceVersion,
  WorkflowVersionSource,
} from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { DropdownMenuItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  DownloadIcon,
  FileCodeIcon,
  FileIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import type { Loaded } from "../load-from-core.tsx";

// Any published version of an independent workflow, for its builders
// (GRA-1329): its definition, as published (`versions.definition`), and
// the code generated from it, read back from what was sealed
// (`workflowResources.source`), each to download. Asked for from the
// version's own menu in History (`VersionSourceItem`), it opens in a
// dialog of its own: a version's source belongs to that version, where a
// picker of versions under the list said nothing of which one it read.
// Core gives them to the workflow's builders alone; nothing here changes
// a version.

/** The name a version's definition downloads as. */
const definitionPath = "definition.json";

/** Saves `text` as a file named after `path`, in the person's downloads. */
const save = (path: string, text: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = path.split("/").at(-1) ?? path;
  link.click();
  URL.revokeObjectURL(url);
};

/** Source files, in a version's menu in History. */
export const VersionSourceItem = ({ onSelect }: { onSelect: () => void }) => {
  const { t } = useLingui();
  return (
    <DropdownMenuItem icon={FileCodeIcon} onSelect={onSelect}>
      {t`Source files`}
    </DropdownMenuItem>
  );
};

/** One version's source files, each to download. */
const SourceFiles = ({ files }: { files: WorkflowVersionSource["files"] }) => {
  const { t } = useLingui();
  return (
    <ItemGroup separated>
      {Object.entries(files).map(([path, text]) => (
        <Item key={path} size="xs">
          <ItemMedia>
            <Icon icon={FileIcon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              <code>{path}</code>
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            <Button
              aria-label={t`Download ${path}`}
              onClick={() => {
                save(path, text);
              }}
              size="sm"
              variant="ghost"
            >
              <Icon icon={DownloadIcon} />
              {t({ message: "Download", context: "download a file" })}
            </Button>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
};

/**
 * One version's source files, read as they show: keyed on the version, so
 * a read for another one opened before it never lands here, and Try again
 * reads them once more.
 */
const SourceOf = ({
  workflow,
  version,
}: {
  workflow: string;
  version: number;
}) => {
  const { loaded, again } = useHeldCoreRead(
    `${workflow}/${version}`,
    async (session): Promise<WorkflowVersionSource["files"]> => {
      const [definition, { files }] = await Promise.all([
        session.versions.definition(
          { kind: "workflow", id: workflow },
          version
        ),
        session.workflowResources.source(workflow, version),
      ]);
      return definition === null
        ? files
        : { [definitionPath]: definition, ...files };
    }
  );
  if (loaded === undefined) {
    return <LoadingLines lines={2} />;
  }
  return loaded.state === "ready" ? (
    <SourceFiles files={loaded.data} />
  ) : (
    <NotLoadedState again={again} page={loaded} />
  );
};

/**
 * History, handed `open` to show a version's source files; for its
 * builders, the dialog that shows them.
 */
export const VersionSource = ({
  workflow,
  versions,
  builder,
  children,
}: {
  workflow: string;
  /** The published versions, as the page read them, for their labels. */
  versions: Loaded<WorkflowResourceVersion[]>;
  builder: boolean;
  children: (open: (version: number) => void) => ReactNode;
}) => {
  const { t } = useLingui();
  const [shown, setShown] = useState<number>();
  const nameOf = (version: number): string =>
    (versions.state === "ready"
      ? versions.data.find((each) => each.version === version)?.label
      : undefined) ?? t`Version ${version}`;
  const open = (version: number): void => {
    // Core gives a version's source to its builders alone.
    if (builder) {
      setShown(version);
    }
  };
  const label = shown === undefined ? "" : nameOf(shown);
  return (
    <>
      {children(open)}
      {builder ? (
        <Dialog
          open={shown !== undefined}
          onOpenChange={(next) => {
            if (!next) {
              setShown(undefined);
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t`Source files of ${label}`}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {shown === undefined ? null : (
                <SourceOf version={shown} workflow={workflow} />
              )}
            </DialogBody>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
};
