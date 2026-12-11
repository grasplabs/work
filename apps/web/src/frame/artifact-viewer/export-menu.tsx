import type { BrainOriginalFile } from "@grasp-os/shared/brain-sources";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  FileCodeIcon,
  FileDocIcon,
  FilePdfIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { copyText } from "../../copy.ts";
import { saveBlob, saveFrom } from "./save-file.ts";

// Export ▾ in the Artifact workspace's bar (⇧⌘E opens it): what a file
// can be taken away as. A document written in Grasp (a document, a
// skill): a Word file (export-docx.ts, loaded only when chosen), a PDF
// through the browser's print (export-print.ts), its Markdown, or a copy
// of it as rich text or as Markdown. An upload kept as it came (a PDF, a
// Word, Excel or PowerPoint file, a picture): the original file, the
// text the Brain read from it, and what the file's viewer makes of it
// (viewers/: the page or slide shown as a picture, a workbook as Excel,
// CSV or JSON), with its Markdown printed to a PDF where asked.

/** One more thing a file can be taken away as, which its viewer makes (a page as a PNG). */
export interface ExportAction {
  label: string;
  icon: IconData;
  run: () => Promise<void>;
}

/** Every prop an ExportMenu takes. */
export interface ExportMenuProps {
  /** The file's title, which what is saved is named after. */
  title: string;
  /** Its text as Markdown, once read. */
  markdown: string | undefined;
  /** A document written in Grasp: Word, PDF and a rich copy are offered. */
  document: boolean;
  /** The file it came from, as it came: offered as it is. */
  originalFile?: BrainOriginalFile | undefined;
  /**
   * The Markdown file Download Markdown saves, when it is more than the
   * text (a skill's `SKILL.md`, its fields with its instructions).
   */
  markdownFile?: { name: string; text: string } | undefined;
  /** What the file's viewer makes of it, after the original. */
  actions?: readonly ExportAction[] | undefined;
  /** Download Markdown's words, when they are more particular ("Download outline (.md)"). */
  markdownLabel?: string | undefined;
  /** Save as PDF… of the text, for a file not written in Grasp (a Word file's). */
  printable?: boolean;
}

/** No more than the menu's own. */
const noActions: readonly ExportAction[] = [];

/** A name a file system takes, from `title`, ending in `.extension`. */
const fileName = (title: string, extension: string): string =>
  `${title.replaceAll(/[\\/:*?"<>|]/gu, " ").trim() || "Document"}.${extension}`;

/**
 * Copies the document as rich text, with its Markdown as the plain text
 * beside it. The clipboard is handed the HTML's promise within the press
 * (`ClipboardItem`), as a browser needs, while the drawing loads.
 */
const copyRich = async (
  html: Promise<string>,
  markdown: string
): Promise<boolean> => {
  const rich = (async () => new Blob([await html], { type: "text/html" }))();
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": rich,
        "text/plain": new Blob([markdown], { type: "text/plain" }),
      }),
    ]);
    return true;
  } catch {
    await Promise.allSettled([rich]);
    return false;
  }
};

/** Runs `work`, saying `failed` when it throws. Outside the component: the React Compiler doesn't compile `try`. */
const attempt = async (work: () => Promise<void>, failed: string) => {
  try {
    await work();
  } catch {
    toast.error(failed);
  }
};

/** An effect's cleanup when it started nothing. */
const holdNothing = () => {
  // Nothing was started.
};

// What each export loads only when chosen. Outside the component: the
// React Compiler doesn't compile `import()`.

/** The document's Markdown drawn as HTML, as the editor draws it. */
const html = async (markdown: string): Promise<string> => {
  const { documentHtmlOf } =
    await import("../document-editor/document-json.ts");
  return documentHtmlOf(markdown);
};

/** Saves the document as a Word file. */
const saveDocx = async (title: string, markdown: string): Promise<void> => {
  const { downloadDocx } = await import("./export-docx.ts");
  await downloadDocx(title, markdown);
};

/** Prints the document, which the browser saves as a PDF. */
const printPdf = async (title: string, markdown: string): Promise<void> => {
  const { printDocument } = await import("./export-print.ts");
  await printDocument(title, await html(markdown));
};

/** Export ▾ (see the file's head): none when there is nothing to take away. */
export const ExportMenu = ({
  title,
  markdown,
  document: written,
  originalFile,
  markdownFile,
  actions = noActions,
  markdownLabel,
  printable = false,
}: ExportMenuProps) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const offered =
    markdown !== undefined || originalFile !== undefined || actions.length > 0;
  // ⇧⌘E opens it, wherever the focus is on the page.
  useEffect(() => {
    if (!offered) {
      return holdNothing;
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "e"
      ) {
        event.preventDefault();
        setOpen(true);
      }
    };
    globalThis.document.addEventListener("keydown", onKey);
    return () => {
      globalThis.document.removeEventListener("keydown", onKey);
    };
  }, [offered]);
  if (!offered) {
    return null;
  }
  const failed = t`That didn't work. Try again in a moment.`;
  const originalName = originalFile?.fileName ?? "";
  return (
    <DropdownMenu
      onOpenChange={(next) => {
        setOpen(next);
      }}
      open={open}
    >
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost">
          {t`Export`}
          <Icon icon={ChevronDownIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {originalFile === undefined ? null : (
          <DropdownMenuItem
            icon={DownloadIcon}
            onSelect={() => {
              saveFrom(`${originalFile.url}?download=1`, originalName);
            }}
          >
            {t`Download original (${originalName})`}
          </DropdownMenuItem>
        )}
        {actions.map((action) => (
          <DropdownMenuItem
            icon={action.icon}
            key={action.label}
            onSelect={async () => {
              await attempt(action.run, failed);
            }}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
        {markdown !== undefined && written ? (
          <>
            <DropdownMenuItem
              icon={FileDocIcon}
              onSelect={async () => {
                await attempt(async () => {
                  await saveDocx(title, markdown);
                }, failed);
              }}
            >
              {t`Download Word (.docx)`}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={FilePdfIcon}
              onSelect={async () => {
                await attempt(async () => {
                  await printPdf(title, markdown);
                }, failed);
              }}
            >
              {t`Save as PDF…`}
            </DropdownMenuItem>
          </>
        ) : null}
        {markdown !== undefined && printable && !written ? (
          <DropdownMenuItem
            icon={FilePdfIcon}
            onSelect={async () => {
              await attempt(async () => {
                await printPdf(title, markdown);
              }, failed);
            }}
          >
            {t`Save as PDF…`}
          </DropdownMenuItem>
        ) : null}
        {markdown === undefined ? null : (
          <DropdownMenuItem
            icon={FileCodeIcon}
            onSelect={() => {
              saveBlob(
                markdownFile?.name ?? fileName(title, "md"),
                new Blob([markdownFile?.text ?? markdown], {
                  type: "text/markdown",
                })
              );
            }}
          >
            {markdownLabel ??
              (originalFile === undefined || written
                ? t`Download Markdown (.md)`
                : t`Download extracted text (.md)`)}
          </DropdownMenuItem>
        )}
        {markdown === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            {written ? (
              <DropdownMenuItem
                icon={CopyIcon}
                onSelect={async () => {
                  const copied = await copyRich(html(markdown), markdown);
                  if (copied) {
                    toast.success(t`Copied as rich text`);
                  } else {
                    toast.error(t`Copying didn't work`);
                  }
                }}
              >
                {t`Copy as rich text`}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              icon={CopyIcon}
              onSelect={async () => {
                if (await copyText(markdown)) {
                  toast.success(t`Copied as Markdown`);
                } else {
                  toast.error(t`Copying didn't work`);
                }
              }}
            >
              {t`Copy as Markdown`}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
