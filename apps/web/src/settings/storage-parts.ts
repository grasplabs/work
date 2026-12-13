import type { StorageCategoryId } from "@grasp-os/shared/org-storage";
import {
  AppWindowIcon,
  ArchiveIcon,
  BrainIcon,
  FolderIcon,
  LayoutGridIcon,
  PaperclipIcon,
  TableIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// Settings › Storage's parts as the page names and draws them: each one's
// name, its mark and its ink (styles.css, which the dot matrix reads by
// name), and how the page writes sizes in decimal units (1 GB = 10^9
// bytes, as R2 counts them), plus reading Damsko's CSS duration tokens.

/** A part of the storage, as the page shows it. */
interface StoragePart {
  label: MessageDescriptor;
  icon: IconData;
  /** Its ink's custom property (styles.css). */
  ink: `--storage-${string}`;
}

export const storageParts: Readonly<Record<StorageCategoryId, StoragePart>> = {
  brain_sources: {
    label: msg`Brain sources`,
    icon: BrainIcon,
    ink: "--storage-brain-sources",
  },
  brain_index: {
    label: msg`Brain index`,
    icon: LayoutGridIcon,
    ink: "--storage-brain-index",
  },
  app_files: {
    label: msg`App files`,
    icon: FolderIcon,
    ink: "--storage-app-files",
  },
  workflow_files: {
    label: msg`Workflow files`,
    icon: WorkflowIcon,
    ink: "--storage-workflow-files",
  },
  chat_files: {
    label: msg`Chat attachments`,
    icon: PaperclipIcon,
    ink: "--storage-chat-files",
  },
  caches: { label: msg`Caches`, icon: ZapIcon, ink: "--storage-caches" },
  apps_releases: {
    label: msg`Apps and releases`,
    icon: AppWindowIcon,
    ink: "--storage-apps-releases",
  },
  audit_archive: {
    label: msg`Audit archive`,
    icon: ArchiveIcon,
    ink: "--storage-audit-archive",
  },
  workspace_db: {
    label: msg`Database`,
    icon: TableIcon,
    ink: "--storage-workspace-db",
  },
};

/** The units a size steps up through, each a thousand of the one before. */
const byteUnits = [
  "byte",
  "kilobyte",
  "megabyte",
  "gigabyte",
  "terabyte",
  "petabyte",
] as const;

/**
 * A size in decimal units, in the page's language: "512 bytes", "14.2 GB".
 * Steps up before it would round to a thousand, so it never reads "1,000 MB".
 */
export const storageBytes = (bytes: number): string => {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 999.95 && unit < byteUnits.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return new Intl.NumberFormat(i18n.locale, {
    style: "unit",
    unit: byteUnits[unit],
    unitDisplay: unit === 0 ? "long" : "short",
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(unit === 0 ? Math.round(value) : value);
};

/**
 * Parses a CSS time value (`"300ms"`, `"0.3s"`) to milliseconds, returning
 * `fallback` when the property is unset or unreadable (as in tests without
 * stylesheets).
 */
export const durationTokenMs = (
  element: Element,
  name: `--damsko-duration-${string}`,
  fallback: number
): number => {
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  if (raw.endsWith("ms")) {
    const parsed = Number(raw.slice(0, -2));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  }
  if (raw.endsWith("s")) {
    const parsed = Number(raw.slice(0, -1)) * 1000;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  }
  return fallback;
};
