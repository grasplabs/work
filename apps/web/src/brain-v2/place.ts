import type { Loaded } from "../load-from-core.tsx";
import type {
  DocumentSummary,
  Folder,
  Library,
  LibraryDocument,
  LibraryRef,
  LibraryScope,
  Page,
} from "./contract.ts";

// Where the reader is in the library, as the address says it: the sidebar,
// the folder list, the island and the reader all follow this one place, so
// a link, Back and Forward move them together. The app's start loads this
// file (the route's loader and the sidebar), so it stays small: the library
// itself comes with the page.

export interface LookSearch {
  scope?: LibraryScope;
  folder?: string;
  /** A document, as `docOf` writes its reference. */
  doc?: string;
  view?: "island" | "folder";
  /** What is searched for: the results stand over the place until it is cleared. */
  q?: string;
}

/** The folder each store opens on. Its own folders stand beside the store's other sections. */
export const homes: Record<LibraryScope, string> = {
  company: "company",
  personal: "private",
};

/** The section of synced records, which the sidebar keeps apart from the company's own pages. */
export const SOURCES = "sources";

/** The address of a place in `scope`: the company's is the one an address need not name. */
export const searchIn = (
  scope: LibraryScope,
  at: Omit<LookSearch, "scope">
): LookSearch => (scope === "company" ? at : { scope, ...at });

/** A reference as the address writes it: `document:handbook/4`, `source:gmail:gmail/0`. */
export const docOf = (ref: LibraryRef): string => {
  if (ref.kind === "entity") {
    return `entity:${ref.store}:${ref.id}`;
  }
  if (ref.kind === "source") {
    return `source:${encodeURIComponent(ref.producer)}:${ref.id}`;
  }
  return ref.kind === "skill"
    ? `skill:${ref.scope}:${ref.name}`
    : `${ref.kind}:${ref.id}`;
};

const plain = /^(?<kind>document|workspace):(?<id>.+)$/u;
const entity = /^entity:(?<store>own|shared):(?<id>.+)$/u;
const source = /^source:(?<producer>[^:]+):(?<id>.+)$/u;
const skill = /^skill:(?<scope>shipped|company|team|personal):(?<name>.+)$/u;

/** The reference `doc` writes, or undefined for an address that names none. */
export const refOf = (doc: string): LibraryRef | undefined => {
  const groupsOf = (pattern: RegExp) => pattern.exec(doc)?.groups;
  const one = groupsOf(plain);
  if (one?.id !== undefined) {
    return {
      kind: one.kind === "workspace" ? "workspace" : "document",
      id: one.id,
    };
  }
  const known = groupsOf(entity);
  if (known?.id !== undefined) {
    return {
      kind: "entity",
      store: known.store === "own" ? "own" : "shared",
      id: known.id,
    };
  }
  const record = groupsOf(source);
  if (record?.id !== undefined && record.producer !== undefined) {
    try {
      return {
        kind: "source",
        producer: decodeURIComponent(record.producer),
        id: record.id,
      };
    } catch {
      return undefined;
    }
  }
  const written = groupsOf(skill);
  const { scope, name } = written ?? {};
  return name !== undefined &&
    (scope === "shipped" ||
      scope === "company" ||
      scope === "team" ||
      scope === "personal")
    ? { kind: "skill", scope, name }
    : undefined;
};

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The address's search: only what reads as a place. */
export const lookSearch = (search: Record<string, unknown>): LookSearch => {
  const folder = textOf(search.folder);
  const doc = textOf(search.doc);
  // The router reads a search of digits alone as a number.
  const q = textOf(typeof search.q === "number" ? String(search.q) : search.q);
  const { scope, view } = search;
  return {
    ...(scope === "personal" ? { scope } : {}),
    ...(folder === undefined ? {} : { folder }),
    ...(doc === undefined ? {} : { doc }),
    ...(view === "island" || view === "folder" ? { view } : {}),
    ...(q === undefined ? {} : { q }),
  };
};

/**
 * Whether the island shows: what the address asks for, else the whole island
 * first and a folder's list once one is chosen. A phone starts with the list.
 * It draws the company alone, never the reader's own store.
 */
export const islandShown = (search: LookSearch, phone: boolean): boolean =>
  search.scope !== "personal" &&
  search.doc === undefined &&
  (search.view === undefined
    ? search.folder === undefined && !phone
    : search.view === "island");

/** The library the pages read. The prototype's is synthetic: a real one takes its place here. */
const readLibrary = async (): Promise<Library> => {
  const { synthetic500k } = await import("./synthetic-500k.ts");
  return synthetic500k;
};

/** A section of the sidebar and its folders; null when it holds too many to list there. */
export interface Section {
  folder: Folder;
  folders: Folder[] | null;
}
export type Sections = Record<LibraryScope, Section[]>;

/** The most folders a section lists in the sidebar. */
const listed = 12;

const sectionsOf = async (
  library: Library,
  scope: LibraryScope
): Promise<Section[]> => {
  const roots = await library.roots(scope);
  return await Promise.all(
    roots.map(async (folder) => {
      const { items, nextCursor } = await library.children(scope, folder.id);
      const folders = items.filter((item) => item.kind === "folder");
      const all = folders.length < items.length || nextCursor === null;
      return {
        folder,
        folders: all && folders.length <= listed ? folders : null,
      };
    })
  );
};

/** What the sidebar lists, read once as the library opens. */
export const readSections = async (): Promise<Sections> => {
  const library = await readLibrary();
  const [company, personal] = await Promise.all([
    sectionsOf(library, "company"),
    sectionsOf(library, "personal"),
  ]);
  return { company, personal };
};

/** The place an address names, read: the folders down to it, what its folder holds, and its document. */
export interface Place {
  library: Library;
  scope: LibraryScope;
  /** From the section down to the open folder, or to the one that holds the open document. */
  path: Folder[];
  /** The store's home, then `path`: where the reader is, for the crumbs. */
  trail: [Folder, ...Folder[]];
  folder: Folder;
  /** The folder's first page. */
  entries: Page<Folder | DocumentSummary>;
  document: LibraryDocument | null;
}

export const readPlace = async ({
  scope = "company",
  folder: id = homes[scope],
  doc,
}: LookSearch): Promise<Loaded<Place>> => {
  const library = await readLibrary();
  const ref = doc === undefined ? undefined : refOf(doc);
  if (doc !== undefined && ref === undefined) {
    return { state: "missing" };
  }
  try {
    const [roots, path, document] = await Promise.all([
      library.roots(scope),
      library.path(scope, ref ?? id),
      ref === undefined ? null : library.read(scope, ref),
    ]);
    const home = roots.find((root) => root.id === homes[scope]);
    const folder = path.at(-1);
    if (home === undefined || folder === undefined) {
      return { state: "missing" };
    }
    const own = await library.children(scope, folder.id);
    // The home stands for its whole store: the other sections first, then
    // the folders of its own.
    const sections =
      folder.id === home.id ? roots.filter((root) => root.id !== home.id) : [];
    return {
      state: "ready",
      data: {
        library,
        scope,
        path,
        trail:
          path[0]?.id === home.id ? [home, ...path.slice(1)] : [home, ...path],
        folder,
        entries: {
          ...own,
          items: [...sections, ...own.items],
          total: own.total + sections.length,
        },
        document,
      },
    };
  } catch {
    // The contract refuses one way: what the reader may not read, and what
    // isn't there, are the same to them.
    return { state: "missing" };
  }
};
