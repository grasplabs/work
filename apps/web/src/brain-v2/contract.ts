export type LibraryRef =
  | { kind: "workspace"; id: string }
  | { kind: "entity"; store: "own" | "shared"; id: string }
  | { kind: "source"; producer: string; id: string }
  | {
      kind: "skill";
      scope: "shipped" | "company" | "team" | "personal";
      name: string;
    }
  | { kind: "document"; id: string };

export type LibraryScope = "company" | "personal";
export type LibrarySort = "name" | "updated";
export type SearchMode = "prefix" | "semantic" | "all";
export type Lod = 0 | 1 | 2;

// Coordinates on the island floor, independent of elevation and viewport.
export interface Anchor {
  x: number;
  y: number;
}
export interface Folder {
  kind: "folder";
  id: string;
  title: string;
  count: number;
  anchor: Anchor;
}

export interface DocumentSummary {
  kind: "item";
  ref: LibraryRef;
  title: string;
  author: string;
  updatedAt: string;
  audience: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
}

export interface SearchHit extends DocumentSummary {
  snippet: string;
  path: Folder[];
  match: "prefix" | "semantic";
}

export interface Peak {
  id: string;
  title: string;
  count: number;
  anchor: Anchor;
  height: number;
  /** Present only at document level. */
  ref?: LibraryRef;
}

export interface Terrain {
  revision: string;
  lod: Lod;
  peaks: Peak[];
}

type SourceRef = Extract<LibraryRef, { kind: "source" }>;
export interface Fact {
  text: string;
  evidence:
    | {
        kind: "citation";
        ref: SourceRef;
        /** The source's own title, so a citation can name it unread. */
        title: string;
        version: string;
        quote: string;
      }
    | { kind: "writer"; badge: string };
}
export interface Disagreement {
  alternatives: [Fact, Fact];
  review: { label: string; href: string };
}
export interface Version {
  version: string;
  updatedAt: string;
  text: string;
}

export type LibraryDocument = Omit<DocumentSummary, "kind"> & {
  capabilities: (
    | "download"
    | "edit"
    | "share"
    | "retire"
    | "remove"
    | "erase"
  )[];
} & (
    | { kind: "written"; markdown: string }
    | {
        kind: "living";
        sections: { heading: string; facts: Fact[] }[];
        disagreements: Disagreement[];
      }
    | {
        kind: "playbook";
        filename: "SKILL.md";
        versions: Version[];
        usedBy: {
          kind: "teammate" | "workflow";
          title: string;
          href: string;
        }[];
      }
    | {
        kind: "source";
        provenance: { producer: string; origin: string };
        versions: Version[];
      }
  );

// Implementations are bound to one reader. Select the store and authorize
// before aggregation, ranking or paging. Never cache composed pages by ref alone.
export interface Library {
  roots: (scope: LibraryScope) => Promise<Folder[]>;
  /** Folders come before documents. */
  children: (
    scope: LibraryScope,
    parentId: string,
    cursor?: string | null,
    sort?: LibrarySort
  ) => Promise<Page<Folder | DocumentSummary>>;
  /** Root first, down to the folder itself, or to the folder that holds the document. */
  path: (scope: LibraryScope, target: LibraryRef | string) => Promise<Folder[]>;
  /** null region selects the whole island. */
  terrain: (
    scope: LibraryScope,
    regionId: string | null,
    lod: Lod,
    revision?: string
  ) => Promise<Terrain>;
  search: (
    scope: LibraryScope,
    query: string,
    mode?: SearchMode,
    cursor?: string | null
  ) => Promise<Page<SearchHit>>;
  read: (scope: LibraryScope, ref: LibraryRef) => Promise<LibraryDocument>;
}
