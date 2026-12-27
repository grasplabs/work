import {
  CircleUserIcon,
  FileIcon,
  FileInvoiceIcon,
  MicIcon,
  TableIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// What kind of thing a source of the Brain is, and the mark its row wears
// where a source is a row rather than a card (a search's passage).

/** What kind of thing a source is: its mark. */
export type SourceKind =
  | "file"
  | "record"
  | "message"
  | "meeting"
  | "person"
  | "workflow"
  | "table";

/** Each kind's mark. */
export const kindIcons: Record<SourceKind, IconData> = {
  file: FileIcon,
  record: FileInvoiceIcon,
  message: FileInvoiceIcon,
  meeting: MicIcon,
  person: CircleUserIcon,
  workflow: WorkflowIcon,
  table: TableIcon,
};
