import { runFileContentPath } from "@grasp-os/shared/run-files";
import type { RunFileListing } from "@grasp-os/shared/run-files";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { DownloadIcon, FileIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { formatBytes } from "../format.ts";

// The files an independent workflow's run finished writing, to download
// from its panel (`workflowResources.runFiles`). Core lists them only
// to whoever may download them, the run's person and the organization's
// admins, and checks again as each
// download streams (core's workflows/run-file-downloads.ts); anyone else
// is shown nothing here, as they see nothing of what the run returned.

/** One file, a row with its size and the way to download it. */
export const FileRow = ({
  workflow,
  run,
  file,
}: {
  workflow: string;
  run: string;
  file: RunFileListing;
}) => {
  const { t } = useLingui();
  const { name } = file;
  return (
    <Item size="xs">
      <ItemMedia>
        <Icon icon={FileIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{formatBytes(file.size)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button asChild size="xs" variant="ghost">
          <a
            aria-label={t`Download ${name}`}
            download
            href={runFileContentPath(workflow, run, file.id)}
          >
            <Icon icon={DownloadIcon} />
            {t({ message: "Download", context: "download a file" })}
          </a>
        </Button>
      </ItemActions>
    </Item>
  );
};
