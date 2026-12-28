import { contractsFormatVersion } from "@grasp-os/runtime/host";
import { releaseFormatVersion } from "@grasp-os/shared/app-releases";
import { errorFields, log } from "@grasp-os/shared/log";
import type { PreviewRefresh } from "@grasp-os/shared/previews";

import { previewAccessMs } from "../pages/frame/staged.ts";
import type { BuildRun } from "./runs.ts";
import type { DraftState } from "./store.ts";

// What the App's preview object built of the draft (preview.ts), for
// every open and update of it: built through the gate and staged once per
// change of the draft (`prepare`, gate.ts), by the object, for every
// builder, as chats' objects
// do their work when something changes and sleep in between. An open is
// then a lookup: the build kept, confirmed staged with one `head`, and
// the viewer's own frame code (preview-rpc.ts). A release
// builds nothing again (core deploys many times a day): a build of another
// compiler or kit opens as it is, and the draft's next change builds with
// this one; only a build nobody kept (none yet, or one whose frame went) is
// built as the open asks, by the same `prepare`.
//
// Kept in the object's own storage, which only it writes and which goes
// with the App (`discard`): a small record naming the staged frame. The
// frame itself is in R2, checked as it is served every time
// (apps/pages/frame/document.ts and modules.ts: core's MAC over the manifest
// and each module, every package graph it bundles still approved). One record
// is kept, the last build that passed the gate, or the App's version a draft
// that changes nothing shows: it stands in while a newer change builds, or is
// refused (the gate's verdict is kept beside it, gate.ts), whichever release
// built it, until a newer one replaces it; no age takes it
// (apps/versions/build-cache.ts `heldMark`). The builds it replaced, and those
// staged that it never was, are noted to delete (`scheduleDelete`): what of
// them no other build names, once no frame handed one can still load it
// (preview.ts): after each pass, and at the object's alarm, set for the
// soonest note (`nextDue`) whenever the notes change (`noted`), so a build
// replaced by the App's last change goes too, with no change after it. So a
// release whose gate refuses the draft as it was leaves its last good build
// running, as a change of the draft's that is refused does; only the verdict
// is the release's own. It names the package graphs it bundles, which are
// checked still approved every time it is handed out (preview.ts), as its
// frame's document checks them: a revocation the object never heard of hands
// out nothing of it either.

/**
 * Raised with each change of what a kept build holds, the page runtime its
 * frame loads included where core now answers what an older one takes for a
 * mistake of the draft's (preview-reach.ts): one of another format is none.
 */
const previewResultFormat = 14;

/** Where the object keeps the last build that built. */
const resultKey = "built";

/**
 * Where the object keeps the draft the build kept was built from, while
 * that build loads files of the App's packages (`keptFrom`): one value,
 * under the 8 MB one takes (Cloudflare's limits page), as its files are
 * at most the App's limits, which leave out `server/_generated/`, kept
 * without it (preview.ts `#keepFrame`), and its definition at most a
 * MiB of JSON.
 */
const keptFromKey = "built-from";

/** Where the object keeps the builds it let go of (`PendingDelete`). */
const pendingDeletesKey = "let-go";

/** A build let go of: its frame's artifact, what it staged in its scope, and from when they may go. */
interface PendingDelete {
  readonly artifact: string;
  /**
   * Its App modules, by address, and its package files' marks, by name
   * (apps/pages/frame/staging.ts `packageAssetNames`).
   */
  readonly modules: readonly string[];
  /** The key of its sealed server code, for a build kept before (`BuildRun.seal`). */
  readonly seal?: string;
  readonly until: number;
}

/**
 * What `kept` staged in its scope, to let go of: its App modules'
 * addresses and its package files' marks (`assets`). One kept in another
 * format is only ever let go of, never handed out (`kept`).
 */
const modulesOf = (
  kept: Pick<StoredResult, "refresh" | "assets">
): string[] => [...Object.keys(kept.refresh.modules), ...(kept.assets ?? [])];

/** A build of the App's preview of its draft, as the object keeps it. */
export interface PreviewResult {
  readonly format: typeof previewResultFormat;
  /**
   * The release and contracts formats (`releaseFormatVersion`,
   * `contractsFormatVersion`) this build's server code (`run`) was sealed
   * in: a release that raises either can no longer load an earlier build's
   * seal, so that kept build is not handed out.
   */
  readonly releaseFormat: typeof releaseFormatVersion;
  readonly contractsFormat: typeof contractsFormatVersion;
  /** The draft's revision it was built at. */
  readonly revision: number;
  /** Its frame's artifact, staged (apps/pages/frame/staged.ts `previewFrame`). */
  readonly artifact: string;
  readonly refresh: PreviewRefresh;
  /**
   * The marks of its package files that are no module, staged in its scope, by
   * name (apps/pages/frame/staging.ts `packageAssetNames`).
   */
  readonly assets: readonly string[];
  /** The approved package graphs its server code and pages import (their builds' `packageGraph`). */
  readonly graphs: readonly string[];
  /**
   * What its pages' calls run on (runs.ts `draftRunOf`); none for an
   * App with no server code to seal.
   */
  readonly run?: BuildRun;
  /**
   * How many entries the kit's changelog had as the last build that
   * passed was built (apps/versions/kit-changes.ts `kitEntries`), which a
   * refused build kept in its place carries forward: those added since, a
   * release's refusal of the draft hands the agent.
   */
  readonly kitEntries: number;
}

/** A build kept, in whichever format: earlier formats lack `assets`, `refresh.pages` or the release/contracts formats. */
type StoredResult = Omit<
  PreviewResult,
  "format" | "releaseFormat" | "contractsFormat" | "assets" | "refresh"
> & {
  readonly format: number;
  readonly releaseFormat?: number;
  readonly contractsFormat?: number;
  readonly assets?: readonly string[];
  readonly refresh: Omit<PreviewRefresh, "pages"> & {
    readonly pages?: readonly string[];
  };
};

/** Whether `kept` is of this format and release/contracts formats: only then is it handed out. */
const ofThisFormat = (kept: StoredResult): kept is PreviewResult =>
  kept.format === previewResultFormat &&
  kept.releaseFormat === releaseFormatVersion &&
  kept.contractsFormat === contractsFormatVersion;

/** Why the draft at one revision didn't build, and whether that is its own doing. */
interface Failed {
  readonly revision: number;
  readonly error: Error;
  /** Its code's own failure, the same at every try: not tried again for that revision. */
  readonly own: boolean;
}

/** How an ask is answered: with what the build that covered it said of itself. */
type Answer<Said> = (said?: Said) => void;

/**
 * The builds of one App's preview, in its object: the last that passed,
 * kept in the object's storage, why the latest didn't, kept in memory (a
 * restart reads it from the gate's verdict, preview.ts), and the one
 * build running. One prepare at a time: a change while one runs has the
 * draft read again once it settled, so of a burst of writes only the
 * first and the last are built. What a build says of itself (`Said`) is
 * its line and its gate's answer.
 */
export class PreviewResults<Said> {
  readonly #storage: SyncKvStorage;
  /** The object's storage, whose transactions `keep` writes in. */
  readonly #durable: DurableObjectStorage;
  /** What runs after each pass, before the next (`prepare`), and on its own between them (`tidy`). */
  readonly #after: () => Promise<void>;
  /** What runs once the builds let go of changed (`nextDue`): after the change is stored, never inside its transaction. */
  readonly #noted: () => void;
  #running: Promise<void> | undefined;
  /** What runs after a pass, run on its own (`tidy`), which the next pass waits for. */
  #tidying: Promise<void> | undefined;
  #again = false;
  /** The asks the next build answers, each with what that build said of itself. */
  readonly #asking: Answer<Said>[] = [];
  #failed: Failed | undefined;
  /** How often what decides a build changed under the same revision (`drop`). */
  #generation = 0;
  /** The generation the build under way began at (`begin`), if it began one. */
  #begun: number | undefined;
  #discarded = false;

  constructor(
    storage: DurableObjectStorage,
    after: () => Promise<void>,
    noted: () => void
  ) {
    this.#durable = storage;
    this.#storage = storage.kv;
    this.#after = after;
    this.#noted = noted;
  }

  /** The last build that built, if one is kept, by whichever release. */
  kept(): PreviewResult | undefined {
    const kept = this.#stored();
    return kept !== undefined && ofThisFormat(kept) ? kept : undefined;
  }

  /**
   * The build kept, in whichever format: what frames may still load, so
   * what is let go of and spared (`#replace`, `named`, `scheduleDelete`, `dueDeletes`).
   */
  #stored(): StoredResult | undefined {
    return this.#storage.get<StoredResult>(resultKey);
  }

  /**
   * Which `drop` a build starting now builds after: what it keeps or fails
   * is said of it. Its asks are answered once it ended unless a `drop`
   * came while it ran (`prepare`).
   */
  begin(): number {
    this.#begun = this.#generation;
    return this.#generation;
  }

  /**
   * Whether a build begun at `generation` (`begin`) still stands for what
   * decides it: the App is there, and nothing changed it since (`drop`).
   */
  holds(generation: number): boolean {
    return !this.#discarded && generation === this.#generation;
  }

  /**
   * Keeps `result` as the last build that built, the one before let go of
   * (`scheduleDelete`), unless the App was removed, or what decides it changed
   * since its build began at `generation` (`drop`): then it is of what no
   * longer holds. With it, the draft it was built from, `from`, or none:
   * both written in one transaction, so neither stands without the other.
   */
  keep(
    result: Omit<PreviewResult, "format" | "releaseFormat" | "contractsFormat">,
    generation: number,
    from?: DraftState
  ): void {
    if (!this.holds(generation)) {
      return;
    }
    this.#durable.transactionSync(() => {
      this.#replace({
        ...result,
        format: previewResultFormat,
        releaseFormat: releaseFormatVersion,
        contractsFormat: contractsFormatVersion,
      });
      if (from === undefined) {
        this.#storage.delete(keptFromKey);
      } else {
        this.#storage.put(keptFromKey, from);
      }
    });
    this.#noted();
    this.#failed = undefined;
  }

  /**
   * The draft the build kept was built from (`keep`), kept while that
   * build loads files of the App's packages: its frame is trusted only so
   * long (apps/pages/frame/staging.ts `isFrameStaged`), past which it is
   * built and staged again from it, as it was, whatever the draft is now
   * (preview.ts `#keepVersion`).
   */
  keptFrom(): DraftState | undefined {
    return this.kept() === undefined
      ? undefined
      : this.#storage.get<DraftState>(keptFromKey);
  }

  /** `kept` as the last build that built, or none; the one before let go of, which frames may still load. */
  #replace(kept?: PreviewResult): void {
    const before = this.#stored();
    if (kept === undefined) {
      this.#storage.delete(resultKey);
      this.#storage.delete(keptFromKey);
    } else {
      this.#storage.put(resultKey, kept);
    }
    // Let go of as its pages or its server code change: the same pages
    // may come with other server code, whose seal the build before held.
    if (
      before !== undefined &&
      (before.artifact !== kept?.artifact ||
        before.run?.seal !== kept?.run?.seal)
    ) {
      // Logged, never thrown: the build it came with is kept all the same.
      try {
        this.#addPendingDelete(
          before.artifact,
          modulesOf(before),
          Date.now() + previewAccessMs,
          before.run?.seal
        );
      } catch (error) {
        log.warn("preview.let_go_unnoted", {
          artifact: before.artifact,
          ...errorFields(error),
        });
      }
    }
  }

  /**
   * Notes the build of `artifact` to delete from `until` on, with those of
   * its App modules `modules` the build kept doesn't use: the kept one's
   * are noted once it is let go of in turn, so a note holds the few a
   * change changed; and, for a build kept before, the key of its sealed
   * server code (`seal`). Throws as the storage does: a build about to be
   * staged is then never staged (preview.ts `#staging`).
   */
  scheduleDelete(
    artifact: string,
    modules: readonly string[],
    until: number,
    seal?: string
  ): void {
    this.#addPendingDelete(artifact, modules, until, seal);
    this.#noted();
  }

  /** `scheduleDelete`, in a transaction of its caller's (`keep`): what changed is told once it is stored. */
  #addPendingDelete(
    artifact: string,
    modules: readonly string[],
    until: number,
    seal?: string
  ): void {
    const kept = this.#stored();
    const used = new Set(kept === undefined ? [] : modulesOf(kept));
    this.#storage.put(pendingDeletesKey, [
      ...this.#pendingDeletes(),
      {
        artifact,
        modules: modules.filter((address) => !used.has(address)),
        ...(seal === undefined ? {} : { seal }),
        until,
      },
    ]);
  }

  #pendingDeletes(): PendingDelete[] {
    return this.#storage.get<PendingDelete[]>(pendingDeletesKey) ?? [];
  }

  /** When the first build let go of may go (`dueDeletes`), null for none. */
  nextDue(): number | null {
    const noted = this.#pendingDeletes();
    return noted.length === 0
      ? null
      : Math.min(...noted.map(({ until }) => until));
  }

  /**
   * The builds let go of that may go at `now`, and what of them no other
   * build names: the kept one, in whichever format, or one let go of that
   * may not go yet.
   */
  dueDeletes(now: number):
    | {
        gone: PendingDelete[];
        artifacts: string[];
        modules: string[];
        seals: string[];
      }
    | undefined {
    const noted = this.#pendingDeletes();
    const gone = noted.filter(({ until }) => until <= now);
    if (gone.length === 0) {
      return undefined;
    }
    const kept = this.#stored();
    const staying: PendingDelete[] = [
      ...(kept === undefined
        ? []
        : [
            {
              artifact: kept.artifact,
              modules: modulesOf(kept),
              ...(kept.run === undefined ? {} : { seal: kept.run.seal }),
              until: Number.POSITIVE_INFINITY,
            },
          ]),
      ...noted.filter(({ until }) => until > now),
    ];
    const artifacts = new Set(staying.map(({ artifact }) => artifact));
    const modules = new Set(staying.flatMap((build) => build.modules));
    const seals = new Set(staying.map(({ seal }) => seal));
    return {
      seals: [
        ...new Set(
          gone.flatMap(({ seal }) => (seal === undefined ? [] : [seal]))
        ),
      ].filter((seal) => !seals.has(seal)),
      gone,
      artifacts: [...new Set(gone.map(({ artifact }) => artifact))].filter(
        (artifact) => !artifacts.has(artifact)
      ),
      modules: [...new Set(gone.flatMap((build) => build.modules))].filter(
        (address) => !modules.has(address)
      ),
    };
  }

  /** Forgets the notes `gone`, deleted. */
  markDeleted(gone: readonly PendingDelete[]): void {
    const keys = new Set(
      gone.map(({ artifact, until }) => `${artifact} ${until}`)
    );
    this.#storage.put(
      pendingDeletesKey,
      this.#pendingDeletes().filter(
        ({ artifact, until }) => !keys.has(`${artifact} ${until}`)
      )
    );
    this.#noted();
  }

  /** Every frame the object names, kept or let go of: what the App's removal deletes. */
  named(): string[] {
    return [this.#stored(), ...this.#pendingDeletes()].flatMap((build) =>
      build === undefined ? [] : [build.artifact]
    );
  }

  /**
   * Notes why the draft at `revision` didn't build, by a build begun at
   * `generation` (`keep`). The build kept, by whichever release, stands
   * in for it.
   */
  fail(
    revision: number,
    error: unknown,
    own: boolean,
    generation: number
  ): void {
    if (generation !== this.#generation) {
      return;
    }
    this.#failed = {
      revision,
      error: error instanceof Error ? error : new Error(String(error)),
      own,
    };
  }

  /**
   * What decides a build changed while the draft's revision didn't (its
   * approved packages): nothing failed or under way stands for it any
   * more, and the next build builds the draft again: one under way builds
   * once more after it, so the asks it overtook are answered by that
   * build. The build kept stays: it is checked still approved every time
   * it is handed out (preview.ts `#kept`).
   */
  drop(): void {
    if (this.#running !== undefined) {
      this.#again = true;
    }
    this.#generation += 1;
    this.#failed = undefined;
  }

  /** Lets go of the build kept: it bundles what is no longer approved. */
  clearKept(): void {
    this.#replace();
    this.#noted();
  }

  /** Why the draft at `revision` didn't build, if it was tried and didn't. */
  failure(revision: number): Failed | undefined {
    return this.#failed?.revision === revision ? this.#failed : undefined;
  }

  /** Whether a pass runs (`prepare`): what runs after it deletes what is due by then. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Whether the App was removed: nothing is built for it any more. */
  get discarded(): boolean {
    return this.#discarded;
  }

  /**
   * Runs `once`, the build of the draft as it is now, until the draft
   * stopped changing under it: joined by every ask while it runs, which it
   * runs once more for. Answers each ask with what the first pass begun
   * after it that no `drop` overtook said of itself (its stages, `once`'s
   * answer; undefined for none, the draft built already or the App
   * removed), then what runs after a pass (`after`); `once` never throws,
   * nor does `after`.
   */
  async prepare(
    once: () => Promise<Said | undefined>
  ): Promise<Said | undefined> {
    const { promise, resolve } = Promise.withResolvers<Said | undefined>();
    this.#asking.push((said) => {
      resolve(said);
    });
    if (this.#running !== undefined) {
      this.#again = true;
      return await promise;
    }
    const run = async (): Promise<void> => {
      let asked: Answer<Said>[] = [];
      try {
        // What runs after a pass, run on its own, ends first: it deletes
        // nothing this pass stages.
        await this.#tidying;
        do {
          this.#again = false;
          asked = this.#asking.splice(0);
          const noted = this.#generation;
          this.#begun = undefined;
          // oxlint-disable-next-line no-await-in-loop -- one after the other, by design
          const said = await once();
          // A build that what decides it changed under (`drop`) kept
          // nothing, and a pass that found the draft built found what that
          // change dropped: the next build, which that change asked for,
          // answers their asks too. A pass is judged by the generation it
          // began at, before it read anything of the build (`begin`).
          if ((this.#begun ?? noted) === this.#generation) {
            for (const answer of asked.splice(0)) {
              answer(said);
            }
          } else {
            this.#asking.unshift(...asked.splice(0));
          }
          // oxlint-disable-next-line no-await-in-loop -- between passes, by design
          await this.#after();
        } while (this.#again && !this.#discarded);
      } finally {
        this.#running = undefined;
        // What is left to let go of, past the pass: the alarm set while it
        // ran only stood by (preview.ts `#nextDeleteAt`).
        this.#noted();
        // Asks no build answered: the App removed, or a build that threw.
        for (const answer of [...asked, ...this.#asking.splice(0)]) {
          answer();
        }
      }
    };
    this.#running = run();
    return await promise;
  }

  /**
   * Runs what runs after a pass (`after`) when no change of the draft
   * asks for one: the object's alarm, once a build let go of may go
   * (`nextDue`). Never beside a pass, so it deletes nothing a pass
   * stages: while one runs, it waits for it, and so for what runs after
   * it; a pass asked meanwhile begins once it ended. Never throws, as
   * `after` doesn't.
   */
  async tidy(): Promise<void> {
    if (this.#running !== undefined) {
      await this.#running;
      return;
    }
    if (this.#tidying !== undefined) {
      await this.#tidying;
      return;
    }
    const tidying = this.#after();
    this.#tidying = tidying;
    try {
      await tidying;
    } finally {
      this.#tidying = undefined;
    }
  }

  /**
   * Builds nothing more, and keeps nothing from now on: the App went.
   * Whether the build under way, if one is, ended within `waitMs`: what
   * it staged is named once it did (`named`).
   */
  async discard(waitMs: number): Promise<boolean> {
    this.#discarded = true;
    const running = this.#running ?? this.#tidying;
    return (
      running === undefined ||
      (await Promise.race([
        running.then(() => true),
        scheduler.wait(waitMs).then(() => false),
      ]))
    );
  }
}
