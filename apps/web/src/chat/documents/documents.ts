import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { createContext, use } from "react";
import type { ReactNode } from "react";

import type { Version } from "./written.ts";

// The documents of a chat, for what stands in it: its cards and questions
// open them. Apart from the reader (reader.tsx), which no page loads before
// a chat's thread shows.

/** A document as the chat names it: by its newest version, which a change is made to, whichever shows. */
export interface NamedDocument {
  /** Which it is, whatever its versions are called. */
  id: string;
  /** Its file's name. */
  name: string;
  /** What a question calls it by, which no other document of the chat is (`referenceTo`). */
  reference: string;
  mark: ReactNode;
  /** Whether an older version of it shows. */
  older: boolean;
}

/** The document that is open, and whether the chat over it shows its thread. */
export interface OverDocument {
  file: NamedDocument;
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
}

interface Documents {
  /** `document` as this chat has it, with the pages it cites; none where its message isn't here. */
  versionOf: (document: ChatDocumentWritten) => Version | undefined;
  open: (document: ChatDocumentWritten) => void;
  /** The newest version of the document a question calls `reference`; none where that could be more than one. */
  referred: (reference: string) => ChatDocumentWritten | undefined;
}

export const DocumentsContext = createContext<Documents | undefined>(undefined);

/** The documents of the chat this stands in. */
export const useDocuments = (): Documents | undefined => use(DocumentsContext);
