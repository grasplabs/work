import { setTimeout as wait } from "node:timers/promises";

// @vitest-environment happy-dom
import type { Source } from "@grasp-os/shared/brain";
import type {
  BrainMemoryShown,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import type {
  BrainLearned,
  BrainOriginalFile,
  BrainSearchPack,
  BrainSourceListed,
  BrainSourceRef,
  BrainSharedUploadsAfter,
  BrainSourcesAfter,
  BrainSourcesFilter,
  BrainUploadMaker,
  BrainSyncStatus,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { brainImageTypes } from "@grasp-os/shared/brain-sources";
import { uploadMaxBytes, uploadTypes } from "@grasp-os/shared/uploads";
import { SidebarProvider, useSidebar } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { DocumentsPage } from "../documents/documents-page.tsx";
import {
  documentsSearchFor,
  documentsSearchOf,
  documentsViewOf,
} from "../documents/documents-view.ts";
import { formatDate, formatDateTime } from "../format.ts";
import { clearBinaryCache } from "../frame/artifact-viewer/binary-cache.ts";
import { exportMarkdownToDocx } from "../frame/artifact-viewer/export-docx.ts";
import { WorkspaceTabsProvider } from "../frame/artifact-viewer/workspace-tabs.ts";
import { useArtifactOpen } from "./artifact-open.ts";
import { SourcesPage } from "./sources-page.tsx";
import { searchOf, sourcesSearchOf, viewOf } from "./sources-view.ts";

// The Brain's Sources page, against core's `brainSources` as the page
// reaches it over RPC, faked: the sources core lists, a page at a time,
// one opened at its newest version and then an older one, among the
// Brain's own sources, newest first, each of which opens its own page;
// search shows recall's pack as core gives it, in its order, with what it
// didn't find and that it was cut short, and opens a result's source at
// its version; each connection says how it feeds the Brain; a refusal is
// said; a file uploads for the readers chosen, and an upload's panel
// offers what core says the person may do to it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const handbook: BrainSourceRef = { producer: "upload", id: "u-1" };
const minutes: BrainSourceRef = { producer: "chat", id: "c-1" };
const older: BrainSourceRef = { producer: "run", id: "r-1" };
const uploaded: BrainSourceRef = { producer: "upload", id: "u-2" };
const shared: BrainSourceRef = { producer: "upload", id: "u-3" };
/** A shared upload for a team since deleted, which the admin may not read. */
const unnamed: BrainSourceRef = { producer: "upload", id: "u-4" };

/** The teams the person is in. */
const teams = [{ id: "t-1", name: "Finance" }];

/** When each listed source was added. */
const addedAt = "2026-11-10T09:00:00.000Z";

/** Who core says made `source`: as given, else its reader for their own upload. */
const madeByOf = (
  source: BrainSourceRef,
  personal: boolean,
  madeBy: BrainUploadMaker | undefined
): BrainUploadMaker | undefined => {
  if (madeBy !== undefined) {
    return madeBy;
  }
  return source.producer === "upload" && personal ? { kind: "you" } : undefined;
};

const listed = (
  source: BrainSourceRef,
  firstLine: string,
  versions = 1,
  personal = false,
  madeBy?: BrainUploadMaker
): BrainSourceListed => {
  const maker = madeByOf(source, personal, madeBy);
  return {
    source,
    version: versions,
    addedAt,
    firstLine,
    scope: personal ? { kind: "own" } : { kind: "company" },
    versions,
    ...(maker === undefined ? {} : { madeBy: maker }),
  };
};

/** When the source read through a connection was last read. */
const lastReadAt = "2026-11-12T10:00:00.000Z";

/** A record agents read through a shared connection an admin opened to the person. */
const deal: BrainSourceRef = { producer: "connected", id: "conn-1/0/abc" };

const texts: Record<string, string> = {
  "conn-1/0/abc@1": "Deal Rotterdam warehouse",
  "u-1@2": "Handbook\nInvoices are paid on Fridays.",
  "u-1@1": "Handbook draft\nInvoices are paid monthly.",
  "c-1@1": "Board minutes",
  "u-sheet@1": "Item,Cost\nDesk,120\nChair,80",
  "u-pdf@1": "Contract\nThe lease runs five years.",
  "u-pic@1": "A chart of the year's revenue",
  "u-word@1": "company-policy.docx\nLeave\nEveryone takes 25 days.",
  // Uploads core kept only the text of: a deck, and a Word file.
  "u-deck@1": "Q3 review.pptx\n\nSlide 1 · Results\n- Revenue rose 12%.",
  "u-memo@1": "Leave memo.docx\nLeave\nEveryone takes 25 days.",
};

/** The files core keeps as they came, by `<id>@<version>`. */
const originals: Record<string, BrainOriginalFile> = {
  "u-word@1": {
    url: "/api/brain/uploads/u-word/1",
    fileName: "company-policy.docx",
    mediaType: uploadTypes.docx,
    bytes: 4096,
  },
  "u-pdf@1": {
    url: "/api/brain/uploads/u-pdf/1",
    fileName: "Contract.pdf",
    mediaType: "application/pdf",
    bytes: 2048,
  },
  "u-pic@1": {
    url: "/api/brain/uploads/u-pic/1",
    fileName: "Revenue.png",
    mediaType: "image/png",
    bytes: 4,
  },
};

const pack: BrainSearchPack = {
  items: [
    {
      source: handbook,
      version: 1,
      position: 0,
      text: "Invoices are paid monthly.",
      whole: true,
      found: "exact",
    },
    {
      source: minutes,
      version: 1,
      position: 0,
      text: "Board minutes",
      whole: false,
      found: "meaning",
    },
  ],
  memories: [
    {
      store: "own",
      id: "m-1",
      statement: "I pay invoices on Fridays",
      quote: "pay them on Fridays",
      context: {
        position: 0,
        text: "Remember: I pay them on Fridays, always.",
      },
      source: null,
      said: "you",
      confirmed: false,
      contested: false,
      found: "words",
    },
    {
      store: "shared",
      id: "m-2",
      statement: "Invoices are paid on Fridays",
      quote: null,
      context: null,
      source: { source: handbook, version: 2 },
      said: "outside",
      confirmed: true,
      contested: true,
      found: "entities",
    },
    {
      store: "shared",
      id: "m-3",
      statement: "Invoices over 10,000 need a second approval",
      quote: null,
      context: null,
      source: null,
      said: "system",
      confirmed: false,
      contested: false,
      found: "words",
    },
  ],
  notFound: ["refunds", "INV-7"],
  truncated: true,
};

/** A question only memories answer: its pack holds no passage. */
const remembered = "fridays";

/** Lets every pending read settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

/** How the faked core answers. */
interface Faked {
  /** Refuses every call with this. */
  refusal?: string;
  /** Shows the page as an admin's. */
  admin?: boolean;
  /**
   * What the person's Delete of the handbook does, as core says: `erase`
   * by default; `remove` for its uploader, it being shared; null for a
   * reader who may not delete it, who may add no version either.
   */
  handbookDeletes?: "erase" | "remove" | null;
  /** Holds each search until it settles. */
  searched?: Promise<boolean>;
  /** Holds each read of a source's first version until it settles. */
  firstRead?: Promise<boolean>;
  /** Lists no source at all. */
  empty?: boolean;
  /** Refuses uploads, and reading what may be done to one, with this. */
  uploadRefusal?: string;
  /** Holds each upload until it settles. */
  uploading?: Promise<boolean>;
  /** Holds each later page of the list until it settles. */
  laterPage?: Promise<boolean>;
  /** Refuses the first upload with this coded error, as core refuses one. */
  firstUploadRefused?: { code: string; message: string };
  /** Holds each new version until it settles. */
  versioning?: Promise<boolean>;
  /** Holds each delete until it settles. */
  deleting?: Promise<boolean>;
  /** Deletes, then answers not found: a delete done before, its answer lost. */
  deleteAnswerLost?: boolean;
  /** Refuses the first new version with this, as a lost answer would. */
  firstVersionRefused?: string;
  /** A shared connection keeps records the person may read, and search finds one. */
  kept?: boolean;
  /**
   * What the Brain learned from each version (`<id>@<version>`, and
   * `#<cursor's memory>` for a page after the first), as core answers:
   * none (null) for any other; a string is a refusal.
   */
  learned?: Record<string, BrainLearned | null | string>;
  /** The Brain's own sources, as `brain.read` gives them. */
  sources?: Source[];
  /** How the person's connections sync, as the brain's layout read it. */
  syncs?: BrainSyncStatus[] | null;
  /** More sources on the first page, after the handbook and the minutes. */
  alsoListed?: BrainSourceListed[];
  /** Where the page opens: its address's search. */
  at?: string;
  /** The page shown: Brain › Sources, or Documents. */
  page?: "sources" | "documents";
}

/** A question nothing the person may read holds: its pack is empty. */
const unmatched = "zeppelin";

/** The Memories page, as far as a link to it goes: where it was asked to open. */
const MemoriesStandIn = () => {
  const { searchStr } = useLocation();
  return <p>Memories page {searchStr}</p>;
};

/** A refusal core meant, with its code, as core sends one (no code: core out of reach). */
const refusedBy = (message: string): Error =>
  Object.assign(new Error(message), { code: "auth.forbidden" });

/** Whether the App shell's sidebar is folded, as its own state says. */
const SidebarState = () => (
  <output data-slot="sidebar-state">{useSidebar().state}</output>
);

/** The App shell's sidebar, as its state says: `expanded` or `collapsed`. */
const sidebarShown = () =>
  document.querySelector('[data-slot="sidebar-state"]')?.textContent;

/** The Brain's layout: the files open kept as tabs, the sidebar folded while one is. */
const BrainShell = () => (
  <WorkspaceTabsProvider full={useArtifactOpen()}>
    <Outlet />
  </WorkspaceTabsProvider>
);

/** Documents as its route shows it, the workspace the whole window while a document is open or a new one written. */
const DocumentsRoute = () => {
  const navigate = useNavigate();
  const view = documentsViewOf(documentsSearchOf(useSearch({ strict: false })));
  return (
    <WorkspaceTabsProvider full={view.kind !== "home"}>
      <DocumentsPage
        onView={(next) => {
          void navigate({
            to: "/documents",
            search: documentsSearchFor(next),
          });
        }}
        teams={teams}
        view={view}
      />
    </WorkspaceTabsProvider>
  );
};

/**
 * Documents' lines as they read: each cell's words, and for when, the
 * time it says (its words depend on today).
 */
const documentLines = (): string[][] =>
  [...document.querySelectorAll<HTMLElement>('a[href^="/documents?id="]')].map(
    (line) =>
      [...line.children].map((cell) =>
        cell instanceof HTMLTimeElement
          ? cell.dateTime
          : cell.textContent.trim()
      )
  );

/** One of Documents' tabs, by its words. */
const documentsTab = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("nav a")].find(
    (each) => each.textContent.trim() === words
  );

/** Shows the page on a faked core, answering as `faked` says. */
const shown = async ({
  refusal,
  searched,
  firstRead,
  empty = false,
  uploadRefusal,
  uploading,
  laterPage,
  firstUploadRefused,
  versioning,
  deleting,
  admin = false,
  handbookDeletes = "erase",
  deleteAnswerLost = false,
  firstVersionRefused,
  kept = false,
  learned = {},
  sources = [],
  syncs = [],
  alsoListed = [],
  at = "",
  page: shownPage = "sources",
}: Faked = {}) => {
  const calls: string[] = [];
  /** The upload id each upload was sent with, in order. */
  const uploadIds: string[] = [];
  /** The version id each new version was sent with, in order. */
  const versionIds: string[] = [];
  const brainSources = {
    list: async (
      after?: BrainSourcesAfter | null,
      filter?: BrainSourcesFilter
    ) => {
      await Promise.resolve();
      calls.push(
        `list${after === undefined || after === null ? "" : ` after ${after.source.id}`}${filter === undefined ? "" : ` ${JSON.stringify(filter)}`}`
      );
      const onScope = (each: BrainSourceListed) =>
        (filter?.scope === undefined ||
          (filter.scope === "own") === (each.scope.kind === "own")) &&
        (filter?.producers === undefined ||
          filter.producers.includes(each.source.producer));
      if (refusal !== undefined) {
        throw refusedBy(refusal);
      }
      if (empty) {
        return { sources: [], next: null };
      }
      if (after !== undefined) {
        await (laterPage ?? Promise.resolve());
      }
      return after === undefined || after === null
        ? {
            sources: [
              listed(handbook, "Handbook", 2, true),
              listed(minutes, "Board minutes"),
              ...alsoListed,
            ].filter(onScope),
            next: { addedAt: "2026-11-10T09:00:00.000Z", source: minutes },
          }
        : {
            // Read through a connection: core says when it was last read.
            sources: [{ ...listed(older, ""), readAt: lastReadAt }].filter(
              onScope
            ),
            next: null,
          };
    },
    versions: async (source: BrainSourceRef) => {
      await Promise.resolve();
      calls.push(`versions ${source.id}`);
      return {
        versions:
          source.id === handbook.id
            ? [
                { version: 2, addedAt: "2026-11-10T09:00:00.000Z" },
                { version: 1, addedAt: "2026-11-09T09:00:00.000Z" },
              ]
            : [{ version: 1, addedAt: "2026-11-10T09:00:00.000Z" }],
        before: null,
      };
    },
    read: async (source: BrainSourceRef, version: number) => {
      await Promise.resolve();
      calls.push(`read ${source.id}@${version}`);
      if (version === 1) {
        await (firstRead ?? Promise.resolve(true));
      }
      const text = texts[`${source.id}@${version}`];
      const originalFile = originals[`${source.id}@${version}`];
      return text === undefined
        ? null
        : {
            source,
            version,
            addedAt: "2026-11-10T09:00:00.000Z",
            text,
            ...(originalFile === undefined ? {} : { originalFile }),
          };
    },
    learned: async (
      source: BrainSourceRef,
      version: number,
      next?: BrainStoreCursor | null
    ) => {
      await Promise.resolve();
      const after =
        next === undefined || next === null ? "" : `#${String(next.memory)}`;
      const answer = learned[`${source.id}@${version}${after}`] ?? null;
      if (typeof answer === "string") {
        throw refusedBy(answer);
      }
      return answer;
    },
    search: async (question: string) => {
      calls.push(`search ${question}`);
      await (searched ?? Promise.resolve());
      if (question === unmatched) {
        return {
          items: [],
          memories: [],
          notFound: [unmatched],
          truncated: false,
        };
      }
      if (kept) {
        return {
          ...pack,
          memories: [],
          items: [
            {
              source: deal,
              version: 1,
              position: 0,
              text: "Deal Rotterdam warehouse",
              whole: true,
              found: "words" as const,
            },
          ],
        };
      }
      return question === remembered ? { ...pack, items: [] } : pack;
    },
    connections: async () => {
      await Promise.resolve();
      return kept
        ? [
            {
              connectionId: "conn-1",
              name: "HubSpot",
              account: "sales@acme.test",
              records: 3,
              lastReadAt: "2026-11-12T10:00:00.000Z",
            },
          ]
        : [];
    },
    upload: async (
      file: { name: string; bytes: Uint8Array },
      readers: BrainUploadReaders,
      uploadId: string
    ) => {
      uploadIds.push(uploadId);
      await (uploading ?? Promise.resolve());
      if (uploadRefusal !== undefined) {
        throw new Error(uploadRefusal);
      }
      if (firstUploadRefused !== undefined && uploadIds.length === 1) {
        throw Object.assign(new Error(firstUploadRefused.message), {
          code: firstUploadRefused.code,
        });
      }
      const team = readers.kind === "team" ? ` ${readers.teamId}` : "";
      calls.push(
        `upload ${file.name} (${file.bytes.byteLength} bytes) for ${readers.kind}${team}`
      );
      return { source: uploaded, version: 1 };
    },
    uploadVersion: async (
      uploadId: string,
      file: { name: string; bytes: Uint8Array },
      versionId: string
    ) => {
      versionIds.push(versionId);
      await (versioning ?? Promise.resolve());
      if (firstVersionRefused !== undefined && versionIds.length === 1) {
        throw new Error(firstVersionRefused);
      }
      calls.push(`uploadVersion ${uploadId} ${file.name}`);
      return { source: handbook, version: 3 };
    },
    // The handbook is the person's upload, for a team of theirs.
    uploadOf: async (uploadId: string) => {
      await Promise.resolve();
      if (uploadRefusal !== undefined) {
        throw refusedBy(uploadRefusal);
      }
      // A Word file the person uploaded is theirs to write too.
      if (uploadId === "u-word" || uploadId === "u-memo") {
        return {
          source: { producer: "upload" as const, id: uploadId },
          readers: { kind: "me" as const },
          mayAddVersion: true,
          deletes: "erase" as const,
        };
      }
      return uploadId === handbook.id
        ? {
            source: handbook,
            readers: { kind: "team" as const, teamId: "t-1" },
            mayAddVersion: handbookDeletes !== null,
            deletes: handbookDeletes,
          }
        : null;
    },
    // What others shared with the person: one upload Ada shared with
    // everyone.
    sharedWithMe: async (after?: BrainSharedUploadsAfter | null) => {
      await Promise.resolve();
      calls.push(
        `sharedWithMe${after === undefined || after === null ? "" : ` after ${after.id}`}`
      );
      if (refusal !== undefined) {
        throw refusedBy(refusal);
      }
      return {
        uploads: empty
          ? []
          : [
              {
                source: shared,
                name: "Travel policy.md",
                madeBy: "Ada",
                scope: { kind: "company" as const },
                uploadedAt: addedAt,
              },
            ],
        next: null,
      };
    },
    // One upload shared with a team: what an admin's listing shows.
    sharedUploads: async () => {
      await Promise.resolve();
      calls.push("sharedUploads");
      // One the admin may read, by name; one for a team since deleted
      // that they weren't in, without it.
      const uploads = [
        {
          source: shared,
          name: "Payroll.vtt",
          readers: { kind: "team" as const, teamId: "t-2" },
          teamName: "Payroll",
          uploaderName: "Ada",
          uploadedAt: "2026-11-10T09:00:00.000Z",
          removedAt: null,
        },
        {
          source: unnamed,
          name: null,
          readers: { kind: "team" as const, teamId: "t-3" },
          teamName: null,
          uploaderName: "Grace",
          uploadedAt: "2026-11-09T09:00:00.000Z",
          // Removed by its uploader: no name, and still listed to erase.
          removedAt: "2026-11-11T09:00:00.000Z",
        },
      ];
      return {
        uploads: uploads.filter(
          ({ source }) => !calls.includes(`deleteUpload ${source.id}`)
        ),
        next: null,
      };
    },
    deleteUpload: async (uploadId: string) => {
      await (deleting ?? Promise.resolve());
      calls.push(`deleteUpload ${uploadId}`);
      if (deleteAnswerLost) {
        throw Object.assign(
          new Error("This upload no longer exists, or you can't see it."),
          {
            code: "brain.upload_not_found",
          }
        );
      }
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { brainSources: typeof brainSources }) => Promise<T>
    ): Promise<T> => await action({ brainSources }),
  };
  const rootRoute = createRootRoute({ component: BrainShell });
  // The page as its route shows it: what it shows in the address.
  const Page = () => {
    const navigate = useNavigate();
    const search = sourcesSearchOf(useSearch({ strict: false }));
    return (
      <SourcesPage
        admin={admin}
        onView={(view) => {
          void navigate({ to: "/brain/sources", search: searchOf(view) });
        }}
        sources={sources}
        syncs={syncs}
        teams={teams}
        view={viewOf(search)}
      />
    );
  };
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/sources",
    validateSearch: sourcesSearchOf,
    component: Page,
  });
  const memoriesPage = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/memories",
    component: MemoriesStandIn,
  });
  const documentsPage = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents",
    validateSearch: documentsSearchOf,
    component: DocumentsRoute,
  });
  const note = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/$noteId",
    component: () => <p>A note</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, memoriesPage, note, documentsPage]),
    history: createMemoryHistory({
      initialEntries: [
        `${shownPage === "documents" ? "/documents" : "/brain/sources"}${at}`,
      ],
    }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        {/* The App shell's, which the workspace's bar holds the sidebar's button of. */}
        <SidebarProvider>
          <SidebarState />
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  await settle();
  return { calls, uploadIds, versionIds, router };
};

/** Chooses `file` in `picker`. */
const pick = async (picker: HTMLInputElement, file: File): Promise<void> => {
  await act(async () => {
    Object.defineProperty(picker, "files", {
      configurable: true,
      value: [file],
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Sends `form`. */
const submitted = async (form: HTMLFormElement): Promise<void> => {
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

/** The Artifact workspace a source opens in, the whole page while it is open. */
const WORKSPACE = 'section[data-slot="artifact-workspace"]';

/** The upload's dialog, while it is open. */
const uploadDialog = (): Element | null =>
  document.querySelector('[role="dialog"]');

/** The text of the upload's dialog, or nothing while it is closed. */
const uploadText = (): string => uploadDialog()?.textContent ?? "";

/** Presses the upload's dialog's Upload. */
const uploadPressed = async (): Promise<void> => {
  const upload = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.trim().startsWith("Upload")
  );
  if (upload === undefined) {
    throw new TypeError("No Upload in the upload's dialog");
  }
  await act(async () => {
    upload.click();
    await Promise.resolve();
  });
  await settle();
};

/** Opens the upload's dialog by the page head's Import files, unless it is open. */
const openUpload = async (): Promise<void> => {
  if (uploadDialog() !== null) {
    return;
  }
  const trigger = [
    ...document.querySelectorAll<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]'
    ),
  ].find((each) => each.textContent.trim() === "Import files");
  if (trigger === undefined) {
    throw new TypeError("No Import files in the page's head");
  }
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  await settle();
};

/** Closes the upload's dialog by its Cancel. */
const cancelUpload = async (): Promise<void> => {
  const cancel = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.trim().startsWith("Cancel")
  );
  if (cancel === undefined) {
    throw new TypeError("No Cancel in the upload's dialog");
  }
  await act(async () => {
    cancel.click();
    await Promise.resolve();
  });
  await settle();
};

/** The upload's file picker as it stands, in its dialog: it starts afresh each time the dialog opens. */
const uploadPicker = (): HTMLInputElement => {
  const picker = [...(uploadDialog()?.querySelectorAll("input") ?? [])].find(
    (input) => input.type === "file"
  );
  if (!picker) {
    throw new TypeError("No upload picker");
  }
  return picker;
};

/** Who may read the upload: each card's radio, by the title it is labelled with. */
const readerCards = (): { title: string; radio: HTMLInputElement }[] =>
  [
    ...(uploadDialog()?.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]'
    ) ?? []),
  ].map((radio) => ({
    title:
      document.querySelector(
        `[id="${radio.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent ?? "",
    radio,
  }));

/** Chooses the readers card titled `title`. */
const chooseReaders = async (title: string): Promise<void> => {
  const card = readerCards().find((each) => each.title === title);
  if (card === undefined) {
    throw new TypeError(`No readers card ${title}`);
  }
  await act(async () => {
    card.radio.click();
    await Promise.resolve();
  });
  await settle();
};

/** The files listed to upload, as their rows read. */
const queuedFiles = (): {
  name: string | null;
  text: string;
  format: string | null;
}[] =>
  [
    ...(uploadDialog()?.querySelectorAll('[aria-label="Files to upload"] li') ??
      []),
  ].map((row) => ({
    name: row.querySelector("[title]")?.getAttribute("title") ?? null,
    text: row.textContent,
    format:
      row.querySelector<HTMLElement>("[data-format]")?.dataset.format ?? null,
  }));

/** Drops `files` on the upload's dropzone, as a drag from the desktop does. */
const dropped = async (files: File[]): Promise<void> => {
  const zone = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.includes("Drop")
  );
  if (zone === undefined) {
    throw new TypeError("No dropzone in the upload's dialog");
  }
  const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
  await act(async () => {
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      zone.dispatchEvent(event);
    }
    await Promise.resolve();
  });
  await settle();
};

/** The page's text as a person sees it: nothing hidden, such as a closed panel. */
const visibleText = (): string => {
  const copy = document.body.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[hidden]")) {
    hidden.remove();
  }
  return copy.textContent;
};

/** A file whose size the browser reports as `size`, its bytes never read. */
const fileSized = (name: string, size: number): File => {
  const file = new File(["WEBVTT"], name, { type: "text/vtt" });
  Object.defineProperty(file, "size", { value: size });
  file.arrayBuffer = () => {
    throw new Error("Read a file past the limit");
  };
  return file;
};

/**
 * Opens the open source's Details from its "…", as a person asks for
 * them: closed until then.
 */
const showDetails = async (): Promise<void> => {
  if (document.querySelector(`${WORKSPACE} aside`) !== null) {
    return;
  }
  const more = document.querySelector<HTMLElement>(
    `${WORKSPACE} [aria-label^="More, "]`
  );
  if (more === null) {
    throw new TypeError("No source open");
  }
  await act(async () => {
    more.click();
    await Promise.resolve();
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((each) => each.textContent.trim() === "Details");
  await act(async () => {
    item?.click();
    await Promise.resolve();
  });
  await settle();
};

/** The opened upload's Replace file picker and its form, in its Details. */
const versionFormOf = async () => {
  await showDetails();
  const picker = [...document.querySelectorAll("input")].find(
    (input) =>
      input.type === "file" &&
      input.closest(WORKSPACE) !== null &&
      input.closest("form") !== null
  );
  const form = picker?.closest("form");
  if (!(picker && form)) {
    throw new TypeError("No new version form");
  }
  return { picker, form };
};

/** The button whose text starts with `label`. */
const buttonOf = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent.startsWith(label)
  );

/**
 * Presses the button whose text starts with `label`: one of the open
 * source's Details opens them first, as a person would.
 */
const press = async (label: string): Promise<void> => {
  if (
    buttonOf(label) === undefined &&
    document.querySelector(WORKSPACE) !== null
  ) {
    await showDetails();
  }
  const button = buttonOf(label);
  if (!button) {
    throw new TypeError(`No button ${label}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/**
 * Presses the open alert dialog's answer that says `label`. Its words come
 * first: the library's action button also holds its working and failed words.
 */
const answer = async (label: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="alertdialog"] button'
    ),
  ].find((each) => each.textContent.trim().startsWith(label));
  if (found === undefined) {
    throw new TypeError(`No answer ${label}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settle();
};

/** Opens the admin's shared uploads, from the page's "…". */
const openSharedUploads = async (): Promise<void> => {
  const more = document.querySelector<HTMLElement>(
    '[aria-label="More, sources"]'
  );
  if (more === null) {
    throw new TypeError("No More, sources");
  }
  await act(async () => {
    more.click();
    await Promise.resolve();
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((each) => each.textContent.trim() === "Manage shared uploads…");
  if (item === undefined) {
    throw new TypeError("No Manage shared uploads…");
  }
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the open Shared uploads dialog. */
const sharedUploads = (): string =>
  [...document.querySelectorAll('[role="dialog"]')].find((each) =>
    each.textContent.startsWith("Shared uploads")
  )?.textContent ?? "";

/** Searches for `question`. */
const search = async (question: string): Promise<void> => {
  const box = document.querySelector("input");
  const form = document.querySelector("form");
  if (!box || !form) {
    throw new TypeError("No search box");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(box, question);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the opened source's workspace. */
const panel = (): string =>
  document.querySelector(WORKSPACE)?.textContent ?? "";

/** The control of the open workspace named `label`. */
const labelled = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`${WORKSPACE} [aria-label="${label}"]`);

/** Clicks `element`, and lets what it starts settle. */
const click = async (element: HTMLElement | null | undefined) => {
  if (element === null || element === undefined) {
    throw new TypeError("Nothing to click");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settle();
};

/** Chooses `item` in the open workspace's menu named `menu` (its "…"). */
const chooseIn = async (menu: string, item: string) => {
  await click(labelled(menu));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent.trim() === item
    )
  );
};

/** Chooses `item` in the open workspace's Export ▾. */
const chooseExport = async (item: string) => {
  await click(
    [
      ...document.querySelectorAll<HTMLButtonElement>(`${WORKSPACE} button`),
    ].find((each) => each.textContent.trim() === "Export")
  );
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent.trim() === item
    )
  );
};

/** Types `value` into the open workspace's document title, as a person would. */
const typeTitle = async (value: string): Promise<void> => {
  const field = labelled("Title");
  if (!(field instanceof HTMLTextAreaElement)) {
    throw new TypeError("No title field");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};

/** The open workspace's button that says `words`. */
const workspaceButton = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(`${WORKSPACE} button`)].find(
    (each) => each.textContent.trim() === words
  );

/** Picks version `version` of the source open, in its Details' version picker. */
const chooseVersion = async (version: number): Promise<void> => {
  await showDetails();
  await click(labelled("Version"));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (each) => each.textContent.trim().startsWith(`Version ${version},`)
    )
  );
};

/** Opens the search result whose source is titled `title`, by its open-version action. */
const openResult = async (title: string): Promise<void> => {
  const button = [...document.querySelectorAll("[data-slot=item]")]
    .find((each) => each.textContent.startsWith(title))
    ?.querySelector("button");
  if (!button) {
    throw new TypeError(`No result ${title}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/** Follows the link whose text starts with `label`. */
const follow = async (label: string): Promise<void> => {
  const link = [...document.querySelectorAll("a")].find((each) =>
    each.textContent.startsWith(label)
  );
  if (!link) {
    throw new TypeError(`No link ${label}`);
  }
  await act(async () => {
    link.click();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the section whose heading is `heading`, as it is or counted, as a library list's is ("Results · 2"). */
const section = (heading: string): string =>
  [...document.querySelectorAll("section[aria-labelledby]")].find((each) => {
    const said = document.querySelector(
      `[id="${each.getAttribute("aria-labelledby")}"]`
    )?.textContent;
    return said === heading || said?.startsWith(`${heading} · `) === true;
  })?.textContent ?? "";

/** A memory as core shows one, about entity `about`. */
const memoryShown = (
  id: string,
  statement: string,
  about: string,
  contested = false
): BrainMemoryShown => ({
  store: "shared",
  id,
  about,
  attribute: null,
  object: null,
  value: null,
  type: "fact",
  statement,
  quote: null,
  source: { source: handbook, version: 2 },
  yours: false,
  learnedAt: "2026-11-10T09:00:00.000Z",
  endedAt: null,
  confirmed: null,
  validFrom: null,
  validUntil: null,
  contested,
});

/**
 * What the handbook's second version taught the Brain: a rule it added,
 * which another source disagrees with, about an entity first seen there;
 * and the first version's rule it replaced, about one seen before.
 */
const handbookLearned: BrainLearned = {
  memories: [
    {
      part: "added",
      memory: {
        ...memoryShown("m-a", "Invoices are paid on Fridays", "e-1", true),
        // Owned by Ada, whom the Brain first saw here too.
        attribute: "owner",
        object: { id: "e-3", name: "Ada" },
      },
      rivals: [
        {
          ...memoryShown("m-r", "Invoices are paid on Mondays", "e-1"),
          // Another source names Grace as the owner.
          attribute: "owner",
          object: { id: "e-4", name: "Grace" },
        },
      ],
      moreRivals: true,
    },
    {
      part: "ended",
      memory: memoryShown("m-b", "Invoices are paid monthly", "e-2"),
      rivals: [],
      moreRivals: false,
    },
    // The handbook's current text no longer says it, and nothing replaced it.
    {
      part: "out",
      memory: memoryShown("m-o", "Invoices are checked by hand", "e-2"),
      rivals: [],
      moreRivals: false,
    },
  ],
  entities: [
    {
      entity: { store: "shared", id: "e-1" },
      kind: "routine",
      name: "Paying invoices",
      unreadable: false,
      borrowed: false,
      firstSeen: true,
    },
    {
      entity: { store: "shared", id: "e-3" },
      kind: "person",
      name: "Ada Lovelace",
      unreadable: false,
      borrowed: false,
      firstSeen: true,
    },
    {
      entity: { store: "shared", id: "e-4" },
      kind: "person",
      name: "Grace Hopper",
      unreadable: false,
      borrowed: false,
      firstSeen: false,
    },
    {
      entity: { store: "shared", id: "e-2" },
      kind: "term",
      name: "Invoice",
      unreadable: false,
      borrowed: false,
      firstSeen: false,
    },
  ],
  next: null,
};

/** The text of the section of what the Brain learned, or none. */
const learnedSection = (): string | undefined =>
  [...document.querySelectorAll("section[aria-labelledby]")].find(
    (each) =>
      document.querySelector(`[id="${each.getAttribute("aria-labelledby")}"]`)
        ?.textContent === "What the Brain learned from this version"
  )?.textContent;

// The dialog closes once a file is uploaded, and its picker starts
// afresh when it opens again: each choice finds it anew.
const choose = async (name: string) => {
  await openUpload();
  await pick(uploadPicker(), new File(["WEBVTT"], name, { type: "text/vtt" }));
};

const submit = async () => {
  await uploadPressed();
};

const pressMore = async () => {
  const more = [
    ...document.querySelectorAll<HTMLButtonElement>("section button"),
  ].find(
    (each) =>
      each.textContent === "Show more" && each.closest(WORKSPACE) !== null
  );
  await act(async () => {
    more?.click();
    await Promise.resolve();
  });
  await settle();
  return more !== undefined;
};

/**
 * Waits for `selector` in the open workspace: a viewer, loaded as it is
 * first drawn (its module, then the file's bytes).
 */
const drawn = async (selector: string): Promise<void> => {
  for (let tick = 0; tick < 50; tick += 1) {
    if (document.querySelector(`${WORKSPACE} ${selector}`) !== null) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one wait after another
    await act(async () => {
      await wait(10);
    });
  }
  throw new TypeError(`Nothing drawn at ${selector}`);
};

/**
 * Core's routes the page fetches: an upload's file, a PDF that isn't one
 * (its viewer says it couldn't open it, as it would) and a picture's
 * bytes; and the person's own export, none started.
 */
const servesFiles = () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      await Promise.resolve();
      if (url.startsWith("/api/brain/uploads/u-pic/")) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { "content-type": "image/png" },
        });
      }
      if (url.startsWith("/api/brain/uploads/")) {
        return new Response(null, { status: 404 });
      }
      return Response.json({ export: null });
    })
  );
};

describe(SourcesPage, () => {
  beforeEach(() => {
    // Core's route of the person's own export, at the page's foot
    // (own-export.tsx, its own tests): none started.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(Response.json({ export: null })))
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    clearBinaryCache();
  });

  it("lists the sources core gives a page at a time, says when one read through a connection was last read, and opens one at its newest version, then an older one", async () => {
    const { calls } = await shown();
    await press("Show more");
    const listedText = document.body.textContent;
    await press("Handbook");
    const newest = panel();
    await chooseVersion(1);
    const oldest = panel();

    expect({
      listed: [
        "Handbook",
        "Board minutes",
        "No first line",
        "2 versions",
        "Only you",
      ].map((text) => listedText.includes(text)),
      moreGone: listedText.includes("Show more"),
      // Once, for the one source core gave a read time, as the day only.
      lastRead: [
        listedText.split(`Last read ${formatDate(lastReadAt)}`).length,
        listedText.includes(formatDateTime(lastReadAt)),
      ],
      // Each row says the day it was added, without the time.
      added: [formatDate(addedAt), formatDateTime(addedAt)].map((text) =>
        listedText.includes(text)
      ),
      newest: newest.includes("Invoices are paid on Fridays."),
      oldest: oldest.includes("Invoices are paid monthly."),
      calls,
    }).toStrictEqual({
      listed: [true, true, true, true, true],
      moreGone: false,
      lastRead: [2, false],
      added: [true, false],
      newest: true,
      oldest: true,
      calls: [
        "list",
        "list after c-1",
        "versions u-1",
        "read u-1@2",
        "read u-1@1",
      ],
    });
  });

  it("drops a later page asked for before an upload read the list again", async () => {
    const later = Promise.withResolvers<boolean>();
    await shown({ laterPage: later.promise });
    await press("Show more");
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    await uploadPressed();
    await settle();
    await act(async () => {
      later.resolve(true);
      await Promise.resolve();
    });
    await settle();
    const listedText = document.body.textContent;

    // The page belonged to the list before the upload: the list read since stands.
    expect({
      older: listedText.includes("No first line"),
      more: listedText.includes("Show more"),
    }).toStrictEqual({ older: false, more: true });
  });

  it("closes the source opened, and leaves the list as it was", async () => {
    await shown();
    await press("Handbook");
    const opened = panel();
    await click(labelled("Back to sources"));

    expect({
      opened: opened.includes("Invoices are paid on Fridays."),
      closed: panel(),
      listed: section("Sources you may read").includes("Handbook"),
    }).toStrictEqual({ opened: true, closed: "", listed: true });
  });

  it("keeps each file opened as a tab, the sidebar folded while one is open: Back keeps them, a tab chosen opens its file, and closing the last leads to the shelf, the sidebar back", async () => {
    const { router } = await shown();
    const before = sidebarShown();
    await press("Handbook");
    const folded = sidebarShown();
    await click(labelled("Back to sources"));
    await press("Board minutes");
    const tabNames = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          `${WORKSPACE} [data-slot="artifact-workspace-tab"]`
        ),
      ].map((each) => ({
        name: each.querySelector("button")?.textContent,
        shown: each.dataset.shown === "true",
      }));
    const both = tabNames();
    await click(
      document.querySelector<HTMLElement>(
        `${WORKSPACE} [data-slot="artifact-workspace-tab"]:not([data-shown]) button`
      )
    );
    const backTo = panel().includes("Invoices are paid on Fridays.");
    await click(labelled("Close Handbook"));
    const left = tabNames();
    await click(labelled("Close Board minutes"));

    expect({
      before,
      folded,
      both,
      backTo,
      left,
      shelf: router.state.location.pathname,
      open: document.querySelector(WORKSPACE) !== null,
      after: sidebarShown(),
    }).toStrictEqual({
      before: "expanded",
      folded: "collapsed",
      both: [
        { name: "Handbook", shown: false },
        { name: "Board minutes", shown: true },
      ],
      backTo: true,
      left: [{ name: "Board minutes", shown: true }],
      shelf: "/brain/sources",
      open: false,
      after: "expanded",
    });
  });

  it("opens a source in the Artifact workspace as the whole page: its mark, title once and version, its raw text, download and details from its menu, its versions and what the Brain learned in its inspector, closed until asked for", async () => {
    const downloads: string[] = [];
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:" })
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function record(this: HTMLAnchorElement) {
        downloads.push(this.download);
      }
    );
    await shown({ learned: { "u-1@2": handbookLearned } });
    await press("Handbook");
    const workspace = document.querySelector(
      `${WORKSPACE}[aria-label="Handbook"]`
    );
    const shelfHidden = document
      .querySelector("[hidden]")
      ?.textContent.includes("Sources you may read");
    const controls = ["Back to sources", "More, Handbook"].filter(
      (label) => labelled(label) === null
    );
    // A page of text is a document: no views, no zoom, and find is its keys alone.
    const quiet = ["View", "Zoom in", "Find in the file"].filter(
      (label) => labelled(label) !== null
    );
    const detailsClosed = document.querySelector(`${WORKSPACE} aside`) === null;
    // Its uploader may write it: its title is a field, said once.
    const title = workspace?.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Title"]'
    )?.value;
    const tabs = [
      ...document.querySelectorAll<HTMLElement>(
        `${WORKSPACE} nav[aria-label="Open files"] [aria-current="page"]`
      ),
    ].map((each) => each.textContent);
    const preview = workspace?.querySelector("article")?.textContent ?? "";
    await chooseExport("Download Markdown (.md)");
    await showDetails();
    const learned = learnedSection() ?? "";
    await click(labelled("Version"));
    const versions = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].map((each) => each.textContent.trim().split(",")[0]);
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();
    await chooseIn("More, Handbook", "View raw text");
    const code = labelled("Code of Handbook")?.textContent ?? "";
    await chooseIn("More, Handbook", "Details");
    const inspectorClosed =
      document.querySelector(`${WORKSPACE} aside`) === null;

    expect({
      workspace: workspace !== null,
      shelfHidden,
      controls,
      quiet,
      detailsClosed,
      title,
      tabs,
      mark: workspace?.querySelector<HTMLElement>("[data-format]")?.dataset
        .format,
      badge: panel().includes("v2"),
      preview: preview.includes("Invoices are paid on Fridays."),
      downloads,
      learned: learned.includes("This version added 1 memory."),
      versions,
      code: code.includes("Invoices are paid on Fridays."),
      inspectorClosed,
    }).toStrictEqual({
      workspace: true,
      shelfHidden: true,
      controls: [],
      quiet: [],
      detailsClosed: true,
      title: "Handbook",
      tabs: ["Handbook"],
      mark: "document",
      badge: true,
      preview: true,
      downloads: ["Handbook.md"],
      learned: true,
      versions: ["Version 2", "Version 1"],
      code: true,
      inspectorClosed: true,
    });
  });

  it("finds in the source shown by ⌘F, counting its matches, and Escape closes find, then the workspace onto the shelf", async () => {
    const { router } = await shown();
    await press("Handbook");
    await act(async () => {
      document.querySelector(WORKSPACE)?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          metaKey: true,
          bubbles: true,
        })
      );
      await Promise.resolve();
    });
    await settle();
    const field = labelled("Find in the file");
    if (!(field instanceof HTMLInputElement)) {
      throw new TypeError("No find field");
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, "fridays");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    const counted = document.querySelector(`${WORKSPACE} output`)?.textContent;
    const escape = async (target: Element | null) => {
      await act(async () => {
        target?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        await Promise.resolve();
      });
      await settle();
    };
    await escape(field);
    const findClosed = labelled("Find in the file") === null;
    const stillOpen = panel() !== "";
    await escape(document.querySelector(WORKSPACE));

    expect({
      counted,
      findClosed,
      stillOpen,
      closed: panel(),
      search: { ...router.state.location.search },
      shelf: section("Sources you may read").includes("Handbook"),
    }).toStrictEqual({
      counted: "1 / 1",
      findClosed: true,
      stillOpen: true,
      closed: "",
      search: {},
      shelf: true,
    });
  });

  it("lays a spreadsheet core kept as text out in the workbook's grid, read only, without the sheet's ribbon, or shows it raw", async () => {
    await shown({
      alsoListed: [
        listed({ producer: "upload", id: "u-sheet" }, "Budget.xlsx"),
      ],
    });
    await press("Budget.xlsx");
    await drawn('[data-viewer="sheet"] [data-slot="sheet-grid"]');
    const views = [...(labelled("View")?.querySelectorAll("button") ?? [])].map(
      (each) => each.textContent.trim()
    );
    const ribbon =
      document.querySelector(`${WORKSPACE} [data-slot="sheet-ribbon"]`) !==
      null;
    const note = document.querySelector(
      `${WORKSPACE} [role="note"]`
    )?.textContent;
    await press("Raw");

    expect({
      views,
      ribbon,
      note,
      raw: labelled("Code of Budget.xlsx")?.textContent.includes("Desk,120"),
      gridGone:
        document.querySelector(`${WORKSPACE} [data-slot="sheet-grid"]`) ===
        null,
    }).toStrictEqual({
      views: ["Table", "Raw"],
      ribbon: false,
      note: "Only its text was kept, so this spreadsheet opens read only, without its formulas or formatting.",
      raw: true,
      gridGone: true,
    });
  });

  it("opens a deck core kept only the text of as a document to read, saying why, with no slides laid out of it", async () => {
    await shown({
      alsoListed: [
        listed({ producer: "upload", id: "u-deck" }, "Q3 review.pptx"),
      ],
    });
    await press("Q3 review.pptx");
    await drawn('[role="note"]');

    expect({
      note: document.querySelector(`${WORKSPACE} [role="note"]`)?.textContent,
      text: panel().includes("Revenue rose 12%."),
      views: labelled("View") === null,
      editable:
        document.querySelector(`${WORKSPACE} [contenteditable="true"]`) !==
        null,
    }).toStrictEqual({
      note: "Only its text was kept, so it opens as a document you can read.",
      text: true,
      views: true,
      editable: false,
    });
  });

  it("writes a Word file core kept only the text of in place in Documents, saved as its next version as a Word file", async () => {
    const { calls } = await shown({
      page: "documents",
      at: "?id=u-memo",
      alsoListed: [
        listed({ producer: "upload", id: "u-memo" }, "Leave memo.docx"),
      ],
    });
    await drawn('[contenteditable="true"]');
    await typeTitle("Leave policy");
    await click(workspaceButton("Save"));

    expect({
      note: document.querySelector(`${WORKSPACE} [role="note"]`),
      saved: calls.filter((call) => call.startsWith("uploadVersion")),
    }).toStrictEqual({
      note: null,
      saved: ["uploadVersion u-memo Leave policy.docx"],
    });
  });

  it("draws a PDF core kept in its viewer, never as an editable document, and shows what the Brain read from it in the “…” until Back to file", async () => {
    servesFiles();
    await shown({
      alsoListed: [listed({ producer: "upload", id: "u-pdf" }, "Contract")],
    });
    await press("Contract");
    await drawn('[data-viewer="pdf"]');
    const viewer = {
      pdf: document.querySelector(`${WORKSPACE} [data-viewer="pdf"]`) !== null,
      editable:
        document.querySelector(`${WORKSPACE} [contenteditable="true"]`) !==
        null,
      writingTools: workspaceButton("Aa") !== undefined,
    };
    await chooseIn("More, Contract", "What the Brain read");
    const read = {
      pdf: document.querySelector(`${WORKSPACE} [data-viewer="pdf"]`) !== null,
      text: panel().includes("The lease runs five years."),
      editable:
        document.querySelector(`${WORKSPACE} [contenteditable="true"]`) !==
        null,
    };
    await chooseIn("More, Contract", "Back to file");
    await drawn('[data-viewer="pdf"]');

    expect({
      viewer,
      read,
      back: document.querySelector(`${WORKSPACE} [data-viewer="pdf"]`) !== null,
    }).toStrictEqual({
      viewer: { pdf: true, editable: false, writingTools: false },
      read: { pdf: false, text: true, editable: false },
      back: true,
    });
  });

  it("opens a Word file core kept as a document written in place in Documents, its ribbon under the bar, saved as its next version as a Word file, its own layout a choice away", async () => {
    const word = await exportMarkdownToDocx(
      "",
      "## Leave\n\nEveryone takes **25 days**."
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        await Promise.resolve();
        return url.startsWith("/api/brain/uploads/u-word/")
          ? new Response(word, {
              headers: { "content-type": uploadTypes.docx },
            })
          : Response.json({ export: null });
      })
    );
    const { calls } = await shown({
      page: "documents",
      at: "?id=u-word",
      alsoListed: [
        listed({ producer: "upload", id: "u-word" }, "company-policy.docx"),
      ],
    });
    await drawn('[contenteditable="true"]');
    const document_ = document.querySelector(
      `${WORKSPACE} [contenteditable="true"]`
    );
    const opened = {
      title: labelled("Title")?.textContent,
      heading: document_?.querySelector("h2")?.textContent,
      bold: document_?.querySelector("strong")?.textContent,
      ribbon:
        document.querySelector(`${WORKSPACE} [data-slot="document-ribbon"]`) !==
        null,
    };
    await typeTitle("Leave policy");
    await click(workspaceButton("Save"));
    const saved = calls.filter((call) => call.startsWith("uploadVersion"));
    // Read again once saved, as core's fake gives the same file back.
    await drawn('[contenteditable="true"]');
    await chooseIn("More, company-policy", "Original Word layout");
    await drawn('[data-viewer="docx"]');

    expect({ opened, saved }).toStrictEqual({
      opened: {
        title: "company-policy",
        heading: "Leave",
        bold: "25 days",
        ribbon: true,
      },
      saved: ["uploadVersion u-word Leave policy.docx"],
    });
  });

  it("draws a picture core kept in the image viewer, offering no Open in Documents, as Grasp can't write one", async () => {
    servesFiles();
    await shown({
      alsoListed: [
        listed({ producer: "upload", id: "u-pic" }, "Revenue chart"),
      ],
    });
    await press("Revenue chart");
    await drawn('[data-viewer="image"]');

    expect({
      image:
        document.querySelector(`${WORKSPACE} [data-viewer="image"]`) !== null,
      editable:
        document.querySelector(`${WORKSPACE} [contenteditable="true"]`) !==
        null,
      elsewhere: workspaceButton("Open in Documents") !== undefined,
    }).toStrictEqual({ image: true, editable: false, elsewhere: false });
  });

  it("writes an upload its reader may add a version to in place in Documents, Save shown once it changed, saving its title and text as its next version in Markdown; another's reads the same, unwritten", async () => {
    const { calls } = await shown({ page: "documents", at: "?id=u-1" });
    await drawn('textarea[aria-label="Title"]');
    const before = workspaceButton("Save") !== undefined;
    await typeTitle("Handbook 2027");
    const offered = workspaceButton("Save") !== undefined;
    await click(workspaceButton("Save"));
    const saved = calls.filter((call) => call.startsWith("uploadVersion"));
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({ page: "documents", at: "?id=u-1", handbookDeletes: null });
    await drawn("h1");
    const readOnly = {
      field: labelled("Title") !== null,
      title: document.querySelector(`${WORKSPACE} h1`)?.textContent,
      text: panel().includes("Invoices are paid on Fridays."),
    };

    expect({ before, offered, saved, readOnly }).toStrictEqual({
      before: false,
      offered: true,
      saved: ["uploadVersion u-1 Handbook 2027.md"],
      readOnly: { field: false, title: "Handbook", text: true },
    });
  });

  it("opens a source to read on Sources, with Open in Documents, which opens it there written in place, for one its reader may write; one they may only read offers none, and the page's head makes no new document", async () => {
    const { router } = await shown();
    const headNew = [...document.querySelectorAll("button")].some((each) =>
      ["New document", "New"].includes(each.textContent.trim())
    );
    await press("Handbook");
    const reading = {
      field: labelled("Title") !== null,
      editable:
        document.querySelector(`${WORKSPACE} [contenteditable="true"]`) !==
        null,
      text: panel().includes("Invoices are paid on Fridays."),
    };
    await click(workspaceButton("Open in Documents"));
    await drawn('textarea[aria-label="Title"]');
    const there = {
      path: router.state.location.pathname,
      search: { ...router.state.location.search },
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({ handbookDeletes: null });
    await press("Handbook");

    expect({
      headNew,
      reading,
      there,
      othersOffered: workspaceButton("Open in Documents") !== undefined,
    }).toStrictEqual({
      headNew: false,
      reading: { field: false, editable: false, text: true },
      there: { path: "/documents", search: { id: "u-1" } },
      othersOffered: false,
    });
  });

  it("lists on Documents the uploads the person may read, newest first, a line each with its name, who may read it, who made it and when, and opens one in the workspace", async () => {
    const { calls, router } = await shown({
      page: "documents",
      alsoListed: [
        listed(
          { producer: "upload", id: "u-word" },
          "company-policy.docx",
          1,
          false,
          { kind: "member", name: "Ada" }
        ),
      ],
    });
    const lines = documentLines();
    await click(
      [...document.querySelectorAll<HTMLElement>("a")].find((each) =>
        each.textContent.includes("company-policy")
      )
    );
    await drawn('[contenteditable="true"]');

    expect({
      listed: calls.filter((call) => call.startsWith("list")),
      lines,
      opened: { ...router.state.location.search },
    }).toStrictEqual({
      listed: ['list {"producers":["upload"]}'],
      lines: [
        ["Handbook", "Only you", "You", addedAt],
        ["company-policy", "Everyone", "Ada", addedAt],
      ],
      opened: { id: "u-word" },
    });
  });

  it("shows on Documents' Shared with me what others shared with the person, by who made each, as its own address, and goes back to Recent", async () => {
    const { calls, router } = await shown({ page: "documents" });
    await click(documentsTab("Shared with me"));
    const sharedLines = documentLines();
    const there = { ...router.state.location.search };
    await click(documentsTab("Recent"));

    expect({
      sharedLines,
      there,
      back: { ...router.state.location.search },
      asked: calls.filter((call) => call.startsWith("sharedWithMe")),
    }).toStrictEqual({
      sharedLines: [["Travel policy", "Everyone", "Ada", addedAt]],
      there: { shelf: "shared" },
      back: {},
      asked: ["sharedWithMe"],
    });
  });

  it("says on Documents' Shared with me when nothing is shared with the person yet", async () => {
    await shown({ page: "documents", at: "?shelf=shared", empty: true });

    expect(document.body.textContent).toContain(
      "Nothing has been shared with you yet."
    );
  });

  it("writes a new document from Documents' New, the cursor in its title, for only its writer at first, and opens the document it became", async () => {
    const { calls, router } = await shown({ page: "documents" });
    await click(
      [...document.querySelectorAll<HTMLElement>("button")].find(
        (each) => each.textContent.trim() === "New"
      )
    );
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (each) => each.textContent.trim() === "Document"
      )
    );
    const composing = { ...router.state.location.search };
    const focused = document.activeElement === labelled("Title");
    const emptyDisabled = workspaceButton("Create document")?.disabled;
    await typeTitle("Expense policy");
    await click(workspaceButton("Create document"));

    expect({
      composing,
      focused,
      emptyDisabled,
      created: calls.filter((call) => call.startsWith("upload ")),
      opened: { ...router.state.location.search },
    }).toStrictEqual({
      composing: { new: "document" },
      focused: true,
      emptyDisabled: true,
      created: ["upload Expense policy.md (17 bytes) for me"],
      opened: { id: uploaded.id },
    });
  });

  it("finds documents on Documents by recall, each upload once by its name at the version found, and leaves out what isn't a document", async () => {
    const { calls } = await shown({ page: "documents" });
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search documents"]'
    );
    if (field === null) {
      throw new TypeError("No search field");
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, "invoices");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    const form = field.closest("form");
    if (form === null) {
      throw new TypeError("No search form");
    }
    await submitted(form);
    const results = [
      ...document.querySelectorAll('[data-slot="item-group"] li'),
    ].map((each) => each.textContent);

    expect({
      searched: calls.filter((call) => call.startsWith("search")),
      // The handbook by its name at the version found, with its passage;
      // the minutes, a chat's, no document.
      results: results.map((row) => [
        row.includes("Handbook draft"),
        row.includes("Invoices are paid monthly."),
        row.includes("Board minutes"),
      ]),
    }).toStrictEqual({
      searched: ["search invoices"],
      results: [[true, true, false]],
    });
  });

  it("offers an upload's raw text, file replaced and delete from its one menu, the last two in its inspector", async () => {
    await shown();
    await press("Handbook");
    const closedBefore = document.querySelector(`${WORKSPACE} aside`) === null;
    await click(labelled("More, Handbook"));
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (each) => each.textContent.trim()
    );
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (each) => each.textContent.trim() === "Delete for good…"
      )
    );

    expect({
      closedBefore,
      items,
      inspector: document.querySelector(`${WORKSPACE} aside`) !== null,
      confirming: document
        .querySelector('[role="alertdialog"]')
        ?.textContent.includes("Delete this upload?"),
    }).toStrictEqual({
      closedBefore: true,
      items: [
        "View raw text",
        "Copy link",
        "Replace file…",
        "Delete for good…",
        "Details",
      ],
      inspector: true,
      confirming: true,
    });
  });

  it("shows recall's pack as core gives it, and opens a result's source at its version", async () => {
    const { calls } = await shown();
    await search("  invoices refunds  ");
    const resultText = section("Results");
    const pageText = document.body.textContent;
    await openResult("Handbook");

    expect({
      order:
        resultText.indexOf("Invoices are paid monthly.") <
        resultText.indexOf("Board minutes"),
      found: ["Exact match", "By meaning", "The best part of its passage"].map(
        (text) => resultText.includes(text)
      ),
      notFound: pageText.includes(
        "Nothing you may read holds refunds and INV-7."
      ),
      truncated: pageText.includes("More was found than fits"),
      opened: panel().includes("Invoices are paid monthly."),
      calls,
    }).toStrictEqual({
      order: true,
      found: [true, true, true],
      notFound: true,
      truncated: true,
      opened: true,
      calls: ["list", "search invoices refunds", "versions u-1", "read u-1@1"],
    });
  });

  it("shows every memory of the pack with where it came from, the passage around it on asking, and opens its source at its version", async () => {
    const { calls } = await shown();
    await search(remembered);
    const resultText = section("Results");
    const before = visibleText();
    await press("The passage around it");
    const opened = visibleText();
    await press("Open version 2");

    expect({
      memories: [
        "What the Brain remembers",
        "I pay invoices on Fridays",
        "pay them on Fridays",
        "Your own word",
        "Only you",
        "Confirmed",
        "By its words",
        "Invoices are paid on Fridays",
        "Upload",
        "Sources disagree",
        "Through what you asked about",
        "Invoices over 10,000 need a second approval",
        "A system's word",
        "An outside party's word",
      ].map((text) => resultText.includes(text)),
      nothingMatched: resultText.includes("Nothing you may read matched."),
      notFound: resultText.includes(
        "Nothing you may read holds refunds and INV-7."
      ),
      passage: {
        before: before.includes("Remember: I pay them on Fridays, always."),
        opened: opened.includes("Remember: I pay them on Fridays, always."),
      },
      source: panel().includes("Invoices are paid on Fridays."),
      calls,
    }).toStrictEqual({
      memories: Array.from({ length: 14 }, () => true),
      nothingMatched: false,
      notFound: true,
      passage: { before: false, opened: true },
      source: true,
      calls: ["list", `search ${remembered}`, "versions u-1", "read u-1@2"],
    });
  });

  it("opens a result at the version it cites, even after another version was picked in its panel", async () => {
    await shown();
    await search("invoices");
    await openResult("Handbook");
    const cited = panel();
    await chooseVersion(2);
    const picked = panel();
    await openResult("Handbook");

    expect({
      cited: cited.includes("Invoices are paid monthly."),
      picked: picked.includes("Invoices are paid on Fridays."),
      again: panel().includes("Invoices are paid monthly."),
    }).toStrictEqual({ cited: true, picked: true, again: true });
  });

  it("shows a version picked as loading until its own text arrives, never the text of the one before", async () => {
    const read = Promise.withResolvers<boolean>();
    await shown({ firstRead: read.promise });
    await press("Handbook");
    const newest = panel();
    await chooseVersion(1);
    const waiting = panel();
    read.resolve(true);
    await settle();

    expect({
      newest: newest.includes("Invoices are paid on Fridays."),
      waiting: waiting.includes("Invoices are paid on Fridays."),
      arrived: panel().includes("Invoices are paid monthly."),
    }).toStrictEqual({ newest: true, waiting: false, arrived: true });
  });

  it("says once that a search found nothing, and what wasn't found only beside what was", async () => {
    await shown();
    await search(unmatched);
    const nothing = document.body.textContent;
    await search("invoices refunds");
    const some = document.body.textContent;

    expect({
      nothing: [
        "Nothing you may read matched.",
        `Nothing you may read holds ${unmatched}.`,
      ].map((text) => nothing.includes(text)),
      some: some.includes("Nothing you may read holds refunds and INV-7."),
    }).toStrictEqual({ nothing: [true, false], some: true });
  });

  it("says when there is nothing in the Brain the person may read", async () => {
    await shown({ empty: true });

    expect(document.body.textContent).toContain(
      "Nothing in the Brain you may read yet"
    );
  });

  it("asks one search at a time: a question sent while one is searched is not asked", async () => {
    const answered = Promise.withResolvers<boolean>();
    const { calls } = await shown({ searched: answered.promise });
    await search("invoices");
    await search("refunds");
    answered.resolve(true);
    await settle();

    expect({
      calls,
      shown: section("Results").includes("Invoices are paid monthly."),
    }).toStrictEqual({ calls: ["list", "search invoices"], shown: true });
  });

  it("shows each connection's sync on the shelf that holds it, says what to do about one that stopped, and says when it couldn't be read", async () => {
    const syncedAt = "2026-11-12T10:00:00.000Z";
    const { router } = await shown({
      syncs: [
        {
          connectionId: "c-mail",
          name: "Gmail",
          account: "me@acme.test",
          own: true,
          state: "syncing",
          attention: null,
          items: 3,
          syncedAt,
        },
        {
          connectionId: "c-drive",
          name: "Google Drive",
          account: null,
          own: true,
          state: "syncing",
          attention: "reconnect",
          items: 5,
          syncedAt,
        },
        {
          connectionId: "c-sites",
          name: "SharePoint",
          account: null,
          own: false,
          state: "listing",
          attention: null,
          items: 12,
          syncedAt: null,
        },
      ],
    });
    const all = section("Connected systems");
    await follow("Connect again");
    const reconnect = router.state.location.pathname;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({ syncs: [] });
    await press("Only you");
    const own = section("Your connections");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown({ syncs: null });
    const unread = document.body.textContent;

    expect({
      all: [
        "Gmail (me@acme.test)",
        `Synced ${formatDate(syncedAt)}`,
        "3 items",
        "Google Drive",
        "Grasp can’t read this connection any more. Connect it again to pick up where it stopped.",
        "Needs attention",
        "SharePoint",
        "Reading it for the first time: 12 items so far",
      ].map((text) => all.includes(text)),
      reconnect,
      // None of theirs: no section at all.
      own,
      unread: unread.includes("Couldn’t read how your connections sync."),
    }).toStrictEqual({
      all: Array.from({ length: 8 }, () => true),
      reconnect: "/connectors",
      own: "",
      unread: true,
    });
  });

  it("shows each source as a card with where it came from and who it answers for, amber with how it stands when its connection needs attention", async () => {
    const drive: BrainSourceRef = { producer: "sync", id: "s-1" };
    const sites: BrainSourceRef = { producer: "sync", id: "s-2" };
    const vision: BrainSourceRef = { producer: "kickoff", id: "k-1" };
    const team: BrainSourceRef = { producer: "upload", id: "u-9" };
    await shown({
      syncs: [
        {
          connectionId: "c-drive",
          name: "Google Drive",
          account: null,
          own: false,
          state: "syncing",
          attention: "reconnect",
          items: 3,
          syncedAt: null,
        },
        {
          connectionId: "c-sites",
          name: "SharePoint",
          account: null,
          own: false,
          state: "syncing",
          attention: null,
          items: 4,
          syncedAt: null,
        },
      ],
      alsoListed: [
        {
          ...listed(drive, "Pricing sheet"),
          scope: { kind: "synced", connectionId: "c-drive" },
        },
        {
          ...listed(sites, "Office rota"),
          scope: { kind: "synced", connectionId: "c-sites" },
        },
        listed(vision, "Our vision"),
        {
          ...listed(team, "Budget 2027"),
          scope: { kind: "team", teamId: "t-1", teamName: "Finance" },
        },
      ],
    });
    /** Each card's sheet's lines, its footer's line, and how it stands. */
    const cards = Object.fromEntries(
      [...document.querySelectorAll("article")].map((card) => [
        card.querySelector("h3")?.textContent ?? "",
        {
          // The sheet's lines: what the shelf knows of it.
          lines: [...card.querySelectorAll("li")].map(
            (line) => line.textContent
          ),
          meta: card.querySelector("p")?.textContent,
          // The lock at its sheet's heading, on what only the person may read.
          locked: card.querySelector("[data-lock]") !== null,
          attention: card.textContent.includes("Needs attention"),
        },
      ])
    );
    const day = formatDate(addedAt);

    expect(cards).toStrictEqual({
      Handbook: {
        lines: ["2 versions"],
        meta: `${day} · Only you`,
        locked: true,
        attention: false,
      },
      "Board minutes": {
        lines: [],
        meta: `${day} · Everyone`,
        locked: false,
        attention: false,
      },
      "Pricing sheet": {
        lines: ["Google Drive"],
        meta: `${day} · Shared as in its system`,
        locked: false,
        attention: true,
      },
      "Office rota": {
        lines: ["SharePoint"],
        meta: `${day} · Shared as in its system`,
        locked: false,
        attention: false,
      },
      "Our vision": {
        lines: ["The company's vision"],
        meta: `${day} · Everyone`,
        locked: false,
        attention: false,
      },
      "Budget 2027": {
        lines: [],
        meta: `${day} · Team Finance`,
        locked: false,
        attention: false,
      },
    });
  });

  it("wears each file's format on its card's sheet, and what wrote it where its title names no format", async () => {
    await shown({
      alsoListed: [
        listed({ producer: "upload", id: "u-word" }, "Board notes.DOCX"),
        listed({ producer: "upload", id: "u-deck" }, "Q3 review.pptx"),
        listed({ producer: "upload", id: "u-sheet" }, "Budget.xlsx"),
        listed({ producer: "upload", id: "u-csv" }, "Leads.csv"),
        listed({ producer: "upload", id: "u-pdf" }, "Contract.pdf"),
        listed({ producer: "roster", id: "r-staff" }, "Staff list"),
      ],
    });
    /** The format each card's mark is drawn for. */
    const cards = Object.fromEntries(
      [...document.querySelectorAll("article")].map((card) => [
        card.querySelector("h3")?.textContent ?? "",
        card.querySelector<HTMLElement>("[data-format]")?.dataset.format,
      ])
    );

    expect({
      word: cards["Board notes.DOCX"],
      deck: cards["Q3 review.pptx"],
      sheet: cards["Budget.xlsx"],
      csv: cards["Leads.csv"],
      pdf: cards["Contract.pdf"],
      staff: cards["Staff list"],
      handbook: cards.Handbook,
      minutes: cards["Board minutes"],
    }).toStrictEqual({
      word: "word",
      deck: "powerpoint",
      sheet: "excel",
      csv: "excel",
      pdf: "pdf",
      staff: "directory",
      handbook: "document",
      minutes: "chat",
    });
  });

  it("holds each source and connection on the shelf of who it answers for, asking core for that shelf alone, and keeps the shelf in the address", async () => {
    const syncs: BrainSyncStatus[] = [
      {
        connectionId: "c-mail",
        name: "Gmail",
        account: null,
        own: true,
        state: "syncing",
        attention: null,
        items: 3,
        syncedAt: "2026-11-12T10:00:00.000Z",
      },
      {
        connectionId: "c-sites",
        name: "SharePoint",
        account: null,
        own: false,
        state: "syncing",
        attention: null,
        items: 12,
        syncedAt: "2026-11-12T10:00:00.000Z",
      },
    ];
    const { calls, router } = await shown({ syncs });
    const shelfText = () => ({
      listed: section("Sources you may read"),
      connections: [
        "Connected systems",
        "Shared connections",
        "Your connections",
      ].map((heading) => section(heading)),
      export: section("Export what only you may read") !== "",
      search: { ...router.state.location.search },
    });
    await press("Company");
    const company = shelfText();
    await press("Teams");
    // Nothing of the first page is a team's: the next may hold one.
    const firstTeams = section("Sources you may read");
    await press("Show more");
    const teamsShelf = shelfText();
    const teamsText = document.body.textContent;
    await press("Only you");
    const own = shelfText();

    expect({
      company: {
        handbook: company.listed.includes("Handbook"),
        minutes: company.listed.includes("Board minutes"),
        connections: company.connections.map((text) =>
          text.includes("SharePoint")
        ),
        export: company.export,
        search: company.search,
      },
      teams: {
        firstTeams,
        empty: teamsText.includes("Nothing is shared with your teams yet"),
        connections: teamsShelf.connections,
        search: teamsShelf.search,
      },
      own: {
        handbook: own.listed.includes("Handbook"),
        minutes: own.listed.includes("Board minutes"),
        connections: own.connections.map((text) => text.includes("Gmail")),
        export: own.export,
        search: own.search,
      },
      calls: calls.filter((call) => call.startsWith("list")),
    }).toStrictEqual({
      company: {
        handbook: false,
        minutes: true,
        connections: [false, true, false],
        export: false,
        search: { scope: "company" },
      },
      teams: {
        firstTeams: "",
        empty: true,
        connections: ["", "", ""],
        search: { scope: "teams" },
      },
      own: {
        handbook: true,
        minutes: false,
        connections: [false, false, true],
        export: true,
        search: { scope: "own" },
      },
      calls: [
        "list",
        'list {"scope":"shared"}',
        'list {"scope":"shared","producers":["upload"]}',
        'list after c-1 {"scope":"shared","producers":["upload"]}',
        'list {"scope":"own"}',
      ],
    });
  });

  it("opens the source and version a link names, on the shelf it names, and keeps the version picked and its closing in the address", async () => {
    const { calls, router } = await shown({
      at: "?scope=own&producer=upload&id=u-1&version=1",
    });
    const linked = panel();
    await chooseVersion(2);
    const picked = {
      text: panel(),
      search: { ...router.state.location.search },
    };
    await click(labelled("Back to sources"));
    const selected = document
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.textContent.trim();

    expect({
      linked: linked.includes("Invoices are paid monthly."),
      selected,
      picked: {
        text: picked.text.includes("Invoices are paid on Fridays."),
        search: picked.search,
      },
      closed: { panel: panel(), search: { ...router.state.location.search } },
      calls: calls.filter((call) => !call.startsWith("list")),
    }).toStrictEqual({
      linked: true,
      selected: "Only you",
      picked: {
        text: true,
        search: { scope: "own", producer: "upload", id: "u-1", version: 2 },
      },
      closed: { panel: "", search: { scope: "own" } },
      calls: ["versions u-1", "read u-1@1", "read u-1@2"],
    });
  });

  it("opens no source for a link that names one malformed, and shows the shelf", async () => {
    const { calls } = await shown({
      at: "?scope=everyone&producer=nothing&id=u-1&version=0",
    });

    expect({
      panel: panel(),
      listed: section("Sources you may read").includes("Handbook"),
      calls,
    }).toStrictEqual({ panel: "", listed: true, calls: ["list"] });
  });

  it("shows each shared connection the person may read once, with its count and last read, and a record from one with when it was read", async () => {
    await shown({ kept: true });
    await press("Company");
    const kept = section("What agents read through shared connections");
    await search("rotterdam");
    // A passage from a source the list hasn't shown is named by what added it.
    await openResult("Read from a shared connection");
    await showDetails();
    const opened = panel();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown();

    expect({
      kept: ["HubSpot (sales@acme.test)", "3 records kept", "Last read"].map(
        (text) => kept.includes(text)
      ),
      opened: ["Deal Rotterdam warehouse", "Read from HubSpot on"].map((text) =>
        opened.includes(text)
      ),
      // None the person may read: no section at all.
      none: section("What agents read through shared connections"),
    }).toStrictEqual({
      kept: [true, true, true],
      opened: [true, true],
      none: "",
    });
  });

  it("lists the Brain's own sources among the kept ones, newest first, the older ones once core's pages reach them, and opens one on its own page", async () => {
    const { router } = await shown({
      sources: [
        {
          id: "src-finance",
          kind: "interview",
          title: "Finance lead interview",
          date: "2026-11-12",
          who: "Finance lead",
          how: "Live, 45 minutes",
        },
        {
          id: "src-directory",
          kind: "import",
          title: "Directory",
          date: "2026-11-01",
        },
        {
          id: "src-gone",
          kind: "chat",
          title: "Forgotten chat",
          date: "2026-11-11",
          removedAt: "2026-11-13",
        },
      ],
    });
    const firstPage = section("Sources you may read");
    await press("Show more");
    const listedText = section("Sources you may read");
    const order = [
      "Finance lead interview",
      "Handbook",
      "Board minutes",
      "No first line",
      "Directory",
    ].map((title) => listedText.indexOf(title));
    await follow("Finance lead interview");

    expect({
      waited: firstPage.includes("Directory"),
      found: order.every((at) => at >= 0),
      order: order.toSorted((a, b) => a - b),
      gone: listedText.includes("Forgotten chat"),
      origin: listedText.includes("Finance lead · Live, 45 minutes"),
      at: router.state.location.pathname,
    }).toStrictEqual({
      waited: false,
      found: true,
      order,
      gone: false,
      origin: true,
      at: "/brain/src-finance",
    });
  });

  it("says why core refused, and shows nothing as listed", async () => {
    await shown({ refusal: "You aren't a member of this organization." });
    const text = document.body.textContent;

    expect({
      refusal: text.includes("You aren't a member of this organization."),
      empty: text.includes("Nothing in the Brain you may read yet"),
    }).toStrictEqual({ refusal: true, empty: false });
  });

  it("uploads a file for the team chosen, then offers its uploader a new version and deleting it", async () => {
    // React says what it can't render right (two children of one key) here.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { calls } = await shown();
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    const options = readerCards().map(({ title }) => title);
    const teamBefore = uploadDialog()?.querySelector('[aria-label="Team"]');
    await chooseReaders("A team");
    // A team of theirs is chosen at once: the first, here their one.
    const team = uploadDialog()
      ?.querySelector('[aria-label="Team"]')
      ?.textContent.trim();
    await uploadPressed();
    await settle();
    const dialogClosed = uploadDialog() === null;
    await press("Handbook");
    await settle();
    await showDetails();
    const opened = panel();
    await press("Delete");
    await press("Delete for good");
    await settle();

    expect({
      options,
      teamBefore: teamBefore ?? null,
      team,
      errors: errors.mock.calls.map(([message]) => String(message)),
      dialogClosed,
      opened: ["AudienceTeam Finance", "Replace file", "Delete"].map((text) =>
        opened.includes(text)
      ),
      closed: panel(),
      calls: calls.filter((call) => !call.startsWith("read")),
    }).toStrictEqual({
      options: ["Only me", "Everyone", "A team"],
      teamBefore: null,
      team: "Finance",
      errors: [],
      dialogClosed: true,
      opened: [true, true, true],
      closed: "",
      calls: [
        "list",
        "upload notes.vtt (6 bytes) for team t-1",
        "versions u-2",
        "list",
        "versions u-1",
        "deleteUpload u-1",
        "list",
      ],
    });
  });

  it("lists the files chosen or dropped with their formats' marks, takes one away, and uploads the rest for everyone", async () => {
    const { calls, uploadIds } = await shown();
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["%PDF"], "Plan.pdf", { type: "application/pdf" })
    );
    await dropped([
      new File(["deck"], "Pitch.pptx"),
      new File(["a,b"], "Budget.xlsx"),
      new File(["?"], "photo.heic"),
    ]);
    const queued = queuedFiles();
    const label = [...(uploadDialog()?.querySelectorAll("button") ?? [])]
      .find((each) => each.textContent.startsWith("Upload"))
      ?.textContent.startsWith("Upload 3 files");
    await act(async () => {
      uploadDialog()
        ?.querySelector<HTMLElement>('[aria-label="Remove Budget.xlsx"]')
        ?.click();
      await Promise.resolve();
    });
    await settle();
    const left = queuedFiles().map(({ name }) => name);
    await chooseReaders("Everyone");
    await uploadPressed();

    expect({
      listed: queued.map(({ format }) => format),
      unreadable: queued[3]?.text.includes(
        "Grasp can't read this kind of file"
      ),
      label,
      left,
      closed: uploadDialog() === null,
      ids: new Set(uploadIds).size,
      calls: calls.filter((call) => call.startsWith("upload")),
    }).toStrictEqual({
      listed: ["pdf", "powerpoint", "excel", "document"],
      unreadable: true,
      label: true,
      left: ["Plan.pdf", "Pitch.pptx", "photo.heic"],
      // The file Grasp can't read, named so on its row, is left out.
      closed: true,
      ids: 2,
      calls: [
        "upload Plan.pdf (4 bytes) for everyone",
        "upload Pitch.pptx (4 bytes) for everyone",
      ],
    });
  });

  it("opens Import files with the files dropped anywhere on the shelf, pictures among them", async () => {
    await shown();
    const shelf = document.querySelector("h1");
    if (shelf === null) {
      throw new TypeError("No page head");
    }
    const dataTransfer = {
      files: [
        new File(["%PDF"], "Plan.pdf", { type: "application/pdf" }),
        new File(["png"], "Whiteboard.png", { type: "image/png" }),
      ],
      types: ["Files"],
      dropEffect: "none",
    };
    const drag = async (type: string) => {
      await act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        shelf.dispatchEvent(event);
        await Promise.resolve();
      });
      await settle();
    };
    await drag("dragenter");
    await drag("dragover");
    const veiled = visibleText().includes("Drop files to import into Sources");
    await drag("drop");
    const queued = queuedFiles();
    expect({
      veiled,
      after: visibleText().includes("Drop files to import into Sources"),
      queued: queued.map(({ name }) => name),
      refused: queued.filter(({ text }) => text.includes("can't read")).length,
    }).toStrictEqual({
      veiled: true,
      after: false,
      queued: ["Plan.pdf", "Whiteboard.png"],
      refused: 0,
    });
  });

  it("chooses Only me until the person picks other readers, and says why an upload or an upload's details were refused", async () => {
    const refused = "Files are being read for many people at the moment.";
    await shown({ uploadRefusal: refused });
    await openUpload();
    const picker = uploadPicker();
    const chosen = readerCards()
      .filter(({ radio }) => radio.checked)
      .map(({ title }) => title);
    // Opening the dialog puts focus on the dialog itself, not on a control in it.
    const focused = document.activeElement?.getAttribute("role") ?? null;
    const emptyText = uploadText();
    await pick(picker, new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" }));
    await uploadPressed();
    const refusedText = uploadText();
    await cancelUpload();
    await press("Handbook");
    await settle();
    await showDetails();

    expect({
      chosen,
      focused,
      accepts: picker.accept,
      // The limit, as core's own holds it.
      says: emptyText.includes(
        "PDF, Word, Excel, PowerPoint, text or pictures, up to 10 MB"
      ),
      uploadSaysWhy: refusedText.includes(refused),
      panelSaysWhy: panel().includes(refused),
    }).toStrictEqual({
      chosen: ["Only me"],
      focused: "dialog",
      accepts: [...Object.keys(uploadTypes), ...Object.keys(brainImageTypes)]
        .map((type) => `.${type}`)
        .join(","),
      says: true,
      uploadSaysWhy: true,
      panelSaysWhy: true,
    });
  });

  it("says it uploads while it does, says a file's text is too long in the person's words, and retries with the same upload's id", async () => {
    // A refused Upload shows so for a moment, and takes no press meanwhile.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = Promise.withResolvers<boolean>();
    const { uploadIds } = await shown({
      uploading: held.promise,
      firstUploadRefused: {
        code: "brain.upload_text_too_long",
        message: "Core's own words",
      },
    });
    await choose("long.vtt");
    await submit();
    const whileHeld =
      uploadDialog()?.querySelector('[aria-busy="true"]') !== null;
    held.resolve(true);
    await settle();
    const refusedText = uploadText();
    act(() => {
      vi.advanceTimersByTime(durations.hold);
    });
    await submit();
    await choose("other.vtt");
    await submit();

    expect({
      whileHeld,
      refused: [
        refusedText.includes("This file's text is too long to keep."),
        refusedText.includes("Core's own words"),
      ],
      sameOnRetry: uploadIds[0] === uploadIds[1],
      newForAnotherFile: uploadIds[2] !== uploadIds[1],
      ids: uploadIds.length,
    }).toStrictEqual({
      whileHeld: true,
      refused: [true, false],
      sameOnRetry: true,
      newForAnotherFile: true,
      ids: 3,
    });
  });

  it("keeps the file picker out of reach while a file uploads, so the next file chosen isn't lost", async () => {
    const held = Promise.withResolvers<boolean>();
    await shown({ uploading: held.promise });
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "first.vtt", { type: "text/vtt" })
    );
    const before = uploadPicker().disabled;
    await uploadPressed();
    const whileUploading = uploadPicker().disabled;
    // Cancel can't take the form, and the file it holds, away meanwhile.
    await cancelUpload();
    const stillOpen =
      uploadDialog()?.querySelector('[aria-busy="true"]') !== null &&
      uploadDialog() !== null;
    held.resolve(true);
    await settle();
    await openUpload();

    expect({
      before,
      whileUploading,
      stillOpen,
      after: uploadPicker().disabled,
    }).toStrictEqual({
      before: false,
      whileUploading: true,
      stillOpen: true,
      after: false,
    });
  });

  it("leaves the source opened meanwhile open when a new version or a delete of another one finishes", async () => {
    const versioned = Promise.withResolvers<boolean>();
    const deleted = Promise.withResolvers<boolean>();
    await shown({
      versioning: versioned.promise,
      deleting: deleted.promise,
    });
    // A new version of the handbook, still under way as the minutes open.
    await press("Handbook");
    await settle();
    await showDetails();
    const versionPicker = [...document.querySelectorAll("input")].find(
      (input) =>
        input.type === "file" &&
        input.closest(WORKSPACE) !== null &&
        input.closest("form") !== null
    );
    const versionForm = versionPicker?.closest("form");
    if (!(versionPicker && versionForm)) {
      throw new TypeError("No new version form");
    }
    await act(async () => {
      Object.defineProperty(versionPicker, "files", {
        configurable: true,
        value: [new File(["WEBVTT"], "handbook.vtt", { type: "text/vtt" })],
      });
      versionPicker.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      versionForm.requestSubmit();
      await Promise.resolve();
    });
    await press("Board minutes");
    await settle();
    versioned.resolve(true);
    await settle();
    const afterVersion = panel();
    // A delete of the handbook, still under way as the minutes open.
    await press("Handbook");
    await settle();
    await press("Delete");
    await press("Delete for good");
    await press("Board minutes");
    await settle();
    deleted.resolve(true);
    await settle();
    const afterDelete = panel();

    expect({
      afterVersion: [
        afterVersion.includes("Board minutes"),
        afterVersion.includes("Invoices"),
      ],
      afterDelete: [
        afterDelete.includes("Board minutes"),
        afterDelete.includes("Invoices"),
      ],
    }).toStrictEqual({
      afterVersion: [true, false],
      afterDelete: [true, false],
    });
  });

  it("offers a shared upload's uploader a Delete that removes it for everyone, them included, saying so", async () => {
    const { calls } = await shown({ handbookDeletes: "remove" });
    await press("Handbook");
    await settle();
    await press("Delete");
    const told = document.body.textContent.includes(
      "Nobody can find or read it from then on, you included, and it can't be brought back. The Brain keeps its history until an admin erases it."
    );
    await answer("Delete");

    expect({
      told,
      calls: calls.filter((call) => call.startsWith("delete")),
      closed: panel(),
    }).toStrictEqual({
      told: true,
      calls: ["deleteUpload u-1"],
      closed: "",
    });
  });

  it("offers a reader who may not delete a shared upload no Delete, and no admin's listing", async () => {
    await shown({ handbookDeletes: null });
    await press("Handbook");
    await settle();

    expect({
      deleteOffered: [...document.querySelectorAll("button")].some(
        (button) => button.textContent.trim() === "Delete"
      ),
      sharedOffered:
        document.querySelector('[aria-label="More, sources"]') !== null,
    }).toStrictEqual({ deleteOffered: false, sharedOffered: false });
  });

  it("lists shared uploads for an admin from the page's menu, by name only if they may read it, team and uploader, and erases one for good", async () => {
    const { calls } = await shown({ admin: true });
    const before = calls.filter((call) => call.startsWith("sharedUploads"));
    await openSharedUploads();
    const sharedText = sharedUploads();
    // Each row's button, by what a screen reader says of it.
    const labels = [...document.querySelectorAll("button")].flatMap(
      (button) => {
        const label = button.getAttribute("aria-label");
        return label !== null && label.startsWith("Erase ") ? [label] : [];
      }
    );
    await press("Erase");
    const told =
      document.querySelector('[role="alertdialog"]')?.textContent ?? "";
    await answer("Erase for good");
    await settle();

    expect({
      listed: [
        "Payroll.vtt",
        "Team Payroll",
        "Uploaded by Ada · ",
        "Team upload",
        "A deleted team",
        "Uploaded by Grace · ",
        "Removed by its uploader",
      ].map((text) => sharedText.includes(text)),
      // The one in use isn't marked removed.
      removedMarks: sharedText.split("Removed by its uploader").length - 1,
      labels,
      // What it erases, and that a workflow's kept state stays unread.
      told: [
        "Every version of it is erased from the Brain",
        "What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.",
      ].map((text) => told.includes(text)),
      after: ["Payroll.vtt", "Team upload"].map((text) =>
        sharedUploads().includes(text)
      ),
      calls: calls.filter(
        (call) => call.startsWith("sharedUploads") || call.startsWith("delete")
      ),
      // Read only once the dialog opens.
      before,
    }).toStrictEqual({
      listed: [true, true, true, true, true, true, true],
      removedMarks: 1,
      labels: ["Erase Payroll.vtt for good", "Erase this upload for good"],
      told: [true, true],
      after: [false, true],
      calls: ["sharedUploads", "deleteUpload u-3", "sharedUploads"],
      before: [],
    });
  });

  it("refuses a file past the limit, new or as a new version, before reading or sending it", async () => {
    const { calls, uploadIds, versionIds } = await shown();
    const tooLarge = uploadMaxBytes + 1;
    await openUpload();
    await pick(uploadPicker(), fileSized("large.vtt", tooLarge));
    await uploadPressed();
    const refusedText = uploadText();
    await cancelUpload();
    await press("Handbook");
    await settle();
    const version = await versionFormOf();
    await pick(version.picker, fileSized("large 2.vtt", tooLarge));
    await submitted(version.form);

    expect({
      sent: [uploadIds.length, versionIds.length],
      calls: calls.filter((call) => call.startsWith("upload")),
      // Named on its row as soon as it is chosen; a new version says so when sent.
      said: [
        refusedText.includes("large.vtt") &&
          refusedText.includes("Larger than 10 MB"),
        panel().includes("This file is larger than 10 MB."),
      ],
    }).toStrictEqual({ sent: [0, 0], calls: [], said: [true, true] });
  });

  it("retries a new version with the same version's id, and gives another file a new one", async () => {
    const lost = "The connection was lost.";
    const { versionIds } = await shown({ firstVersionRefused: lost });
    await press("Handbook");
    await settle();
    const { picker, form } = await versionFormOf();
    await pick(picker, new File(["WEBVTT"], "v2.vtt", { type: "text/vtt" }));
    await submitted(form);
    const refusedText = panel();
    await submitted(form);
    // The panel shows the new version, with a form of its own.
    const next = await versionFormOf();
    await pick(
      next.picker,
      new File(["WEBVTT"], "v3.vtt", { type: "text/vtt" })
    );
    await submitted(next.form);

    expect({
      refused: refusedText.includes(lost),
      sameOnRetry: versionIds[0] === versionIds[1],
      newForAnotherFile: versionIds[2] !== versionIds[1],
      ids: versionIds.length,
    }).toStrictEqual({
      refused: true,
      sameOnRetry: true,
      newForAnotherFile: true,
      ids: 3,
    });
  });

  it("reads again what is there after a delete answered as not found, done before or no longer theirs, with no refusal shown", async () => {
    const { calls } = await shown({ admin: true, deleteAnswerLost: true });
    await press("Handbook");
    await settle();
    await press("Delete");
    const before = calls.length;
    await press("Delete for good");
    await settle();
    const afterPanel = calls.slice(before);
    // The first row's: Payroll.vtt.
    await openSharedUploads();
    await press("Erase");
    const beforeErase = calls.length;
    await answer("Erase for good");
    await settle();

    expect({
      refusalShown: document.body.textContent.includes(
        "This upload no longer exists"
      ),
      // The list and the opened source, read again: still open.
      afterPanel: afterPanel.filter(
        (call) => call === "list" || call === "versions u-1"
      ),
      stillOpen: panel().includes("Handbook"),
      afterErase: calls
        .slice(beforeErase)
        .filter((call) => call !== "list" && !call.startsWith("read")),
    }).toStrictEqual({
      refusalShown: false,
      // The opened source's panel first, then the list round it.
      afterPanel: ["versions u-1", "list"],
      stillOpen: true,
      afterErase: ["deleteUpload u-3", "sharedUploads"],
    });
  });

  it("reads an admin's shared uploads afresh each time their dialog opens, so an upload since is among them", async () => {
    const { calls } = await shown({ admin: true });
    await openSharedUploads();
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="dialog"] [aria-label="Close"]')
        ?.click();
      await Promise.resolve();
    });
    await settle();
    const closed = sharedUploads();
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    await uploadPressed();
    await settle();
    await openSharedUploads();

    expect({
      closed,
      calls: calls.filter((call) => call.startsWith("sharedUploads")),
    }).toStrictEqual({
      closed: "",
      calls: ["sharedUploads", "sharedUploads"],
    });
  });

  it("shows what the Brain learned from the version shown: what it added, replaced, what is no longer in it, and what contradicts it", async () => {
    await shown({ learned: { "u-1@2": handbookLearned } });
    await press("Handbook");
    await showDetails();
    const learned = learnedSection() ?? "";

    expect(
      [
        "This version added 1 memory.",
        "Invoices are paid on Fridays",
        "Paying invoices",
        "New",
        "This version replaced 1 memory from an earlier version.",
        "Invoices are paid monthly",
        "Invoice",
        "1 memory from an earlier version is no longer in this source.",
        "Invoices are checked by hand",
        "1 memory this version added is contradicted elsewhere.",
        "Contradicted by: Invoices are paid on Mondays",
        "More memories contradict it.",
      ].filter((text) => !learned.includes(text))
    ).toStrictEqual([]);
  });

  it.each([
    ["a memory of the version is about", "Invoice", "entity=e-2&kind=term"],
    [
      "a memory of the version relates to",
      "Ada Lovelace",
      "entity=e-3&kind=person",
    ],
    [
      "another source's disagreeing memory relates to",
      "Grace Hopper",
      "entity=e-4&kind=person",
    ],
  ])("opens on the Memories page the entity %s", async (_how, name, opens) => {
    await shown({ learned: { "u-1@2": handbookLearned } });
    await press("Handbook");
    await showDetails();
    const link = [...document.querySelectorAll("a")].find(
      (each) => each.textContent === name
    );
    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    await settle();

    expect(document.body.textContent).toContain(
      `Memories page ?store=shared&${opens}`
    );
  });

  it("says when the Brain learned nothing from a version, shows nothing for one core answers none of, and says why core refused", async () => {
    await shown({
      learned: {
        "u-1@2": { memories: [], entities: [], next: null },
        "c-1@1": "The Brain is busy.",
      },
    });
    await press("Handbook");
    await showDetails();
    const nothing = learnedSection();
    await chooseVersion(1);
    const none = learnedSection();
    await press("Board minutes");
    await showDetails();
    const refused = learnedSection() ?? "";

    expect({
      nothing,
      none,
      refused: {
        why: refused.includes("The Brain is busy."),
        again: refused.includes("Try again"),
      },
    }).toStrictEqual({
      nothing:
        "What the Brain learned from this versionThe Brain hasn't learned anything from this version.",
      none: undefined,
      refused: { why: true, again: true },
    });
  });

  // Erased, or the reader taken off it, since the first page: core answers
  // none alike, and the page says the one thing that is true of both.
  it.each(["erased", "no longer the reader's to read"])(
    "says once, in place of what it showed, that what the Brain learned is no longer theirs to read when a later page answers none (%s)",
    async () => {
      const [added] = handbookLearned.memories;
      await shown({
        learned: {
          "u-1@2": {
            ...handbookLearned,
            memories: added === undefined ? [] : [added],
            next: { at: "2026-11-10T09:00:00.000Z", memory: "m-a" },
          },
          "u-1@2#m-a": null,
        },
      });
      await press("Handbook");
      await showDetails();
      const offered = await pressMore();

      expect({
        offered,
        section: learnedSection(),
        offeredAgain: await pressMore(),
      }).toStrictEqual({
        offered: true,
        section:
          "What the Brain learned from this versionYou can no longer read what the Brain learned from this version.",
        offeredAgain: false,
      });
    }
  );

  it("reads what the Brain learned a page at a time, its counts said to be so far while more follow", async () => {
    const [added] = handbookLearned.memories;
    await shown({
      learned: {
        "u-1@2": {
          ...handbookLearned,
          memories: added === undefined ? [] : [added],
          next: { at: "2026-11-10T09:00:00.000Z", memory: "m-a" },
        },
        "u-1@2#m-a": {
          ...handbookLearned,
          memories: [
            {
              part: "added",
              memory: memoryShown("m-c", "Receipts go to Finance", "e-2"),
              rivals: [],
              moreRivals: false,
            },
          ],
        },
      },
    });
    await press("Handbook");
    await showDetails();
    const first = learnedSection() ?? "";
    const more = [
      ...document.querySelectorAll<HTMLButtonElement>("section button"),
    ].find(
      (each) =>
        each.textContent === "Show more" && each.closest(WORKSPACE) !== null
    );
    await act(async () => {
      more?.click();
      await Promise.resolve();
    });
    await settle();
    const both = learnedSection() ?? "";

    expect({
      first: first.includes("So far, this version added 1 memory."),
      both: [
        "This version added 2 memories.",
        "Invoices are paid on Fridays",
        "Receipts go to Finance",
      ].every((text) => both.includes(text)),
      more: both.includes("Show more"),
    }).toStrictEqual({ first: true, both: true, more: false });
  });
});
