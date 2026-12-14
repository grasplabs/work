import { FileDocIcon, FileIcon, ImageIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// A file's mark in an App's Code view (app-code.tsx), by its extension:
// compact monochrome labels for source and config formats, or a quiet icon
// for plain documents, images and unknown types.

/** What stands beside a file's name in the tree and its open tab. */
export type FileMark =
  | { kind: "label"; label: string }
  | { kind: "icon"; icon: IconData };

const marksByExtension: Readonly<Record<string, FileMark>> = {
  ts: { kind: "label", label: "TS" },
  mts: { kind: "label", label: "TS" },
  tsx: { kind: "label", label: "TSX" },
  js: { kind: "label", label: "JS" },
  mjs: { kind: "label", label: "JS" },
  jsx: { kind: "label", label: "JSX" },
  json: { kind: "label", label: "{}" },
  css: { kind: "label", label: "CSS" },
  html: { kind: "label", label: "<>" },
  md: { kind: "label", label: "MD" },
  sql: { kind: "label", label: "SQL" },
  yaml: { kind: "label", label: "YML" },
  yml: { kind: "label", label: "YML" },
  txt: { kind: "icon", icon: FileDocIcon },
  svg: { kind: "icon", icon: ImageIcon },
};

const plainFile: FileMark = { kind: "icon", icon: FileIcon };

/**
 * The lowercase extension of the file at `path`, or `undefined` when its
 * basename has none (including dotfiles like `.gitignore` or extensionless
 * files inside dotted folders like `v1.0/Makefile`).
 */
export const extensionOf = (path: string): string | undefined => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) {
    return undefined;
  }
  return name.slice(dot + 1).toLowerCase();
};

/** The mark of the file at `path`, a plain file icon for a type it doesn't know. */
export const fileMarkOf = (path: string): FileMark => {
  const extension = extensionOf(path);
  return extension !== undefined && Object.hasOwn(marksByExtension, extension)
    ? (marksByExtension[extension] ?? plainFile)
    : plainFile;
};
