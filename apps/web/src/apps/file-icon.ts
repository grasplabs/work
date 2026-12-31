import {
  FileCodeIcon,
  FileDocIcon,
  FileIcon,
  ImageIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// A file's icon in an App's Code view (app-code.tsx), by its extension.

const documents: ReadonlySet<string> = new Set(["md", "txt"]);
const code: ReadonlySet<string> = new Set([
  "ts",
  "mts",
  "tsx",
  "js",
  "mjs",
  "jsx",
  "json",
  "css",
  "html",
  "sql",
  "yaml",
  "yml",
]);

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

/** The icon of the file at `path`: code, a document, a picture, or any other file. */
export const fileIconOf = (path: string): IconData => {
  const extension = extensionOf(path) ?? "";
  if (code.has(extension)) {
    return FileCodeIcon;
  }
  if (documents.has(extension)) {
    return FileDocIcon;
  }
  return extension === "svg" ? ImageIcon : FileIcon;
};
