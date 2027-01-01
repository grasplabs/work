import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ChevronDownIcon,
  DownloadIcon,
  FileDocIcon,
  FileIcon,
  FilePdfIcon,
  Icon,
  MonitorIcon,
  TableIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatsOf, saveWork } from "./work-files.ts";
import type { WorkFormat } from "./work-files.ts";
import type { Version } from "./written.ts";

// How a person saves what an agent wrote: the file they asked for on one
// press, and what else it can be behind the button beside it.

const styles = stylex.create({
  both: { display: "flex", alignItems: "center", gap: space["1"] },
  // On a phone the mark says it alone, beside a title.
  words: { display: { default: "inline", [media.maxSm]: "none" } },
});

const icons: Readonly<Record<WorkFormat, IconData>> = {
  word: FileDocIcon,
  pdf: FilePdfIcon,
  markdown: FileIcon,
  powerpoint: MonitorIcon,
  excel: TableIcon,
  csv: TableIcon,
};

/** What each file is saved by, and the saving of `version` as one; `tab` is the one of a spreadsheet that shows, which a CSV file is of. */
const useSave = (version: Version, tab: number) => {
  const { t, i18n } = useLingui();
  const [saving, setSaving] = useState(false);
  const words: Readonly<Record<WorkFormat, string>> = {
    word: t`Download as Word`,
    pdf: t`Download as PDF`,
    markdown: t`Download as Markdown`,
    powerpoint: t`Download as PowerPoint`,
    excel: t`Download as Excel`,
    csv: t`Download as CSV`,
  };
  const save = async (format: WorkFormat): Promise<void> => {
    setSaving(true);
    try {
      await saveWork(version, format, { locale: i18n.locale, tab });
    } catch {
      toast.error(t`This couldn't be exported. Try again.`);
    }
    setSaving(false);
  };
  return { words, saving, save };
};

/** Saves the file that was asked for, by its mark alone: a card's. */
export const SaveButton = ({ version }: { version: Version }) => {
  const { words, saving, save } = useSave(version, 0);
  const [first] = formatsOf(version.document);
  return (
    <Button
      aria-label={words[first]}
      disabled={saving}
      onClick={() => {
        void save(first);
      }}
      size="icon"
      title={words[first]}
      variant="ghost"
    >
      <Icon icon={DownloadIcon} />
    </Button>
  );
};

export const SaveButtons = ({
  version,
  tab = 0,
}: {
  version: Version;
  /** The tab of a spreadsheet that shows. */
  tab?: number;
}) => {
  const { t } = useLingui();
  const { words, saving, save } = useSave(version, tab);
  const [first, ...others] = formatsOf(version.document);
  return (
    <div {...stylex.props(styles.both)}>
      <Button
        aria-label={words[first]}
        disabled={saving}
        onClick={() => {
          void save(first);
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={DownloadIcon} />
        <span {...stylex.props(styles.words)}>{words[first]}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Other files`}
            disabled={saving}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {others.map((format) => (
            <DropdownMenuItem
              icon={icons[format]}
              key={format}
              onSelect={() => {
                void save(format);
              }}
            >
              {words[format]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};
