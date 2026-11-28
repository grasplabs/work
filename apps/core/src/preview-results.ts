import { compilerVersion } from "@grasp-os/compiler";
import type { PreviewRefresh } from "@grasp-os/shared/chat";

// What the App's preview object built of the draft (app-preview.ts), for
// every open and update of it: built and staged once per change of the
// draft (`prepare`), by the object, for every builder, as chats' objects
// do their work when something changes and sleep in between. An open is
// then a lookup: the build kept, confirmed staged with one `head`, and
// the viewer's own frame token and lease (app-preview-rpc.ts). Only a
// build nobody kept (the first open of a release, a build the sweep took)
// is built as the open asks, by the same `prepare`.
//
// Kept in the object's own storage, which only it writes and which goes
// with the App (`discard`): a small record naming the staged frame. The
// frame itself is in R2, checked as it is served every time (page-frame.ts:
// core's MAC over the manifest and each module, every package graph it
// bundles still approved). One record is kept, the last build that built:
// it stands in while a newer change builds, or doesn't build.

/**
 * Raised with each change of what a kept build holds. A build of another
 * format, or another release of core or of the toolchain, is none: the
 * draft is built again for this one.
 */
const previewResultFormat = 1;

/** Where the object keeps the last build that built. */
const resultKey = "built";

/** What builds the preview, as a kept build names it (`previewResultFormat`). */
const releaseOf = (env: Pick<Env, "CF_VERSION_METADATA">): string =>
  JSON.stringify([
    previewResultFormat,
    compilerVersion,
    env.CF_VERSION_METADATA?.id ?? null,
  ]);

/** A build of the App's preview of its draft, as the object keeps it. */
export interface PreviewResult {
  /** What built it (`releaseOf`). */
  readonly release: string;
  /** The draft's revision it was built at. */
  readonly revision: number;
  /** Its frame's artifact, staged (page-frame.ts `previewFrame`). */
  readonly artifact: string;
  readonly refresh: PreviewRefresh;
  /** The draft had no page that builds: the App's version built in its place. */
  readonly fallback?: true;
}

/** Why the draft at one revision didn't build, and whether that is its own doing. */
interface Failed {
  readonly revision: number;
  readonly error: Error;
  /** Its code's own failure, the same at every try: not tried again for that revision. */
  readonly own: boolean;
}

/**
 * The builds of one App's preview, in its object: the last that built,
 * kept in the object's storage, why the latest didn't, kept in memory (a
 * restart builds it again), and the one build running. One prepare at a
 * time: a change while one runs has the draft read again once it settled,
 * so of a burst of writes only the first and the last are built.
 */
export class PreviewResults {
  readonly #storage: SyncKvStorage;
  #running: Promise<void> | undefined;
  #again = false;
  #failed: Failed | undefined;
  /** Whether what decides a build changed at the same revision: the next build builds. */
  #stale = false;
  #discarded = false;

  constructor(storage: SyncKvStorage) {
    this.#storage = storage;
  }

  /** The last build that built, if one of this release is kept. */
  kept(env: Pick<Env, "CF_VERSION_METADATA">): PreviewResult | undefined {
    const kept = this.#storage.get<PreviewResult>(resultKey);
    return kept?.release === releaseOf(env) ? kept : undefined;
  }

  /** Keeps `result` as the last build that built, unless the App was removed. */
  keep(
    env: Pick<Env, "CF_VERSION_METADATA">,
    result: Omit<PreviewResult, "release">
  ): void {
    if (this.#discarded) {
      return;
    }
    this.#storage.put(resultKey, { ...result, release: releaseOf(env) });
    this.#failed = undefined;
  }

  /** Notes why the draft at `revision` didn't build. */
  fail(revision: number, error: unknown, own: boolean): void {
    this.#failed = {
      revision,
      error: error instanceof Error ? error : new Error(String(error)),
      own,
    };
  }

  /**
   * What decides a build changed while the draft's revision didn't (its
   * approved packages): the next build of the draft builds it, rather than
   * keep what was built, or failed, at that revision.
   */
  stale(): void {
    this.#stale = true;
    this.#failed = undefined;
  }

  /** Whether the build to run now must build (`stale`), once. */
  takeStale(): boolean {
    const stale = this.#stale;
    this.#stale = false;
    return stale;
  }

  /** Why the draft at `revision` didn't build, if it was tried and didn't. */
  failure(revision: number): Failed | undefined {
    return this.#failed?.revision === revision ? this.#failed : undefined;
  }

  /** Whether the App was removed: nothing is built for it any more. */
  get discarded(): boolean {
    return this.#discarded;
  }

  /**
   * Runs `once`, the build of the draft as it is now, until the draft
   * stopped changing under it: joined by every ask while it runs, which it
   * runs once more for. Answers once none is left; `once` never throws.
   */
  async prepare(once: () => Promise<void>): Promise<void> {
    if (this.#running !== undefined) {
      this.#again = true;
      await this.#running;
      return;
    }
    const run = async (): Promise<void> => {
      try {
        do {
          this.#again = false;
          // oxlint-disable-next-line no-await-in-loop -- one after the other, by design
          await once();
        } while (this.#again && !this.#discarded);
      } finally {
        this.#running = undefined;
      }
    };
    this.#running = run();
    await this.#running;
  }

  /**
   * Builds nothing more, and keeps nothing from now on: once the build
   * under way stopped, so nothing is staged or kept after the App went.
   */
  async discard(): Promise<void> {
    this.#discarded = true;
    await this.#running;
    this.#storage.delete(resultKey);
  }
}
