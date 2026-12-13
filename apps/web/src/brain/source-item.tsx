import {
  BrainIcon,
  CircleUserIcon,
  CodeIcon,
  FileIcon,
  FileInvoiceIcon,
  Globe2Icon,
  MicIcon,
  TableIcon,
  WandSparklesIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

// What kind of thing a source of the Brain is, and the mark its row wears
// where a source is a row rather than a card (a search's passage).

/** What kind of thing a source is: its mark. */
export type SourceKind =
  | "file"
  | "web"
  | "record"
  | "message"
  | "meeting"
  | "person"
  | "agent"
  | "workflow"
  | "table"
  | "memory"
  | "code";

/** Each kind's mark. */
export const kindIcons: Record<SourceKind, IconData> = {
  file: FileIcon,
  web: Globe2Icon,
  record: FileInvoiceIcon,
  message: FileInvoiceIcon,
  meeting: MicIcon,
  person: CircleUserIcon,
  agent: WandSparklesIcon,
  workflow: WorkflowIcon,
  table: TableIcon,
  memory: BrainIcon,
  code: CodeIcon,
};
