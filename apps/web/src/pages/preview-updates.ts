import type { PreviewApplied, PreviewLoad } from "@grasp-os/runtime/page";
import { shownAt } from "@grasp-os/shared/chat";
import type {
  PreviewAt,
  PreviewBuilt,
  PreviewRefresh,
} from "@grasp-os/shared/chat";
import { buildFailed } from "@grasp-os/shared/functions";
import type { PreviewStartReason } from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";

// The page's side of the App's preview taking its draft's writes in the
// frame it has open (spec 19.2.1): core builds each write once, for every
// preview, and pushes the build on the draft's watch the page already
// follows (`DraftTold.preview`, core's app-preview.ts `#tellBuilt`); the
// page hands the frame the address of the page's module over the frame's
// own bridge, with nothing asked of core. The frame imports it, loading
// from core only the modules the write changed, and swaps it in with
// React Fast Refresh (@grasp-os/runtime's preview-updates.ts). The frame
// isn't started again, so what the page holds stays.
//
// The page decides what the frame is handed, never the frame:
// - only a build of a revision past the one the frame shows, or another
//   build of that one (built by a newer release); one handed at a time,
//   then the newest pushed meanwhile, so an older push never overrides a
//   newer one, and one pushed twice is handed once;
// - a build of another version of the App than the one the frame shows,
//   which it can't swap in, starts the frame afresh on it, as a published
//   App's page does on a new version;
// - when a build would import a module the frame evaluated before but
//   no longer runs (a build back to an earlier write, or the version
//   swapped back after one failed to render), a new visit, under which
//   the frame evaluates every module afresh: a browser evaluates one
//   address once, and Refresh takes only code evaluated anew;
// - nothing the frame couldn't load as it is: a build on another
//   release's kit (the frame's import map names every file of the kit it
//   opened on, and is fixed), one loading a file of the App's packages
//   the map points nowhere, or elsewhere (newly approved packages: the
//   browser would load it unchecked, or not at all), a new visit of a
//   build that loads any (its package files' addresses under the visit's,
//   which the map doesn't point anywhere either), or past the versions
//   and bytes one frame takes (`previewResetRevisions`,
//   `previewResetBytes`, spec 18.1),
//   starts the frame afresh instead; so does a new visit whose modules
//   don't evaluate (`#hand`).
//
// A page that follows the draft again (a reconnect, or a push it missed)
// is told the latest at once (core's draft-followers.ts), so it converges
// on the newest build without asking for it.
//
// When a build fails, doesn't evaluate or fails to render, the frame
// keeps showing the last version that worked, and the page says so
// (`fallback`); when the page reports a problem, it says that
// (`problem`). Neither says that anyone is fixing it: only the App's chat
// knows that (page-frame.tsx `FrameStatusLine`). The agent hears of it from
// the preview's reports (core's preview-reports.ts), never the person as a
// stack trace. While a newer revision is on its way (the
// watch told it, its build not yet), the frame keeps showing the one it
// has and the page says it is behind. Core builds again by itself a
// build it stopped at a bound (`page.build_slow`), the page still behind,
// and pushes that it failed only once it keeps stopping.

/**
 * How the preview is: `healthy`; showing an earlier build than the draft's
 * newest, which is being built (`behind`); showing a page that ran into a
 * `problem`; or showing the last version that worked in place of a newer
 * one that doesn't (`fallback`). Never whether anyone works on it.
 */
export type PreviewHealth = "healthy" | "behind" | "problem" | "fallback";

/**
 * Why the frame starts afresh: an update of another version of the App
 * (`version`), one on a kit file its import map doesn't name (`kit`), one
 * loading a file of the App's packages it names no integrity for, or
 * another (`packages`),
 * one the frame answered it can't go on with (`frame`), or one past what
 * one frame takes (`full`, spec 18.1), which the page says.
 */
export type PreviewReset = Extract<
  PreviewStartReason,
  "version" | "kit" | "packages" | "frame" | "full"
>;

/** What the page does for a preview's updates. */
export interface PreviewUpdatesHost {
  /** Says how the preview is now. */
  health: (health: PreviewHealth) => void;
  /** Starts the frame afresh: a build can't come in through Refresh. */
  reset: (why: PreviewReset) => void;
  /** The frame shows the build `at` names now: what its calls name. */
  moved: (at: PreviewAt) => void;
  /** The frame shows a build it was handed now, of these pages, and whether it reads sample data (`PreviewRefresh`). */
  pages?: (pages: readonly string[], sampleData: boolean) => void;
}

/**
 * Whether `code`, why a build failed, says the draft's code doesn't build
 * (`buildFailed`), or core kept stopping on it (`page.build_slow`): the
 * frame shows an earlier version in its place.
 */
const unbuilt = (code: string): boolean =>
  buildFailed(code) || code === "page.build_slow";

/** What the frame's receiver answers each version with. */
type FrameReceiver = (load: PreviewLoad) => Promise<PreviewApplied>;

/**
 * What the frame holds of its modules: the visit it imports in, the
 * modules it evaluated in it, and those of the version it runs.
 */
interface Evaluated {
  visit: number;
  seen: Set<string>;
  running: ReadonlySet<string>;
}

/**
 * The bytes the frame evaluates loading `version` with `seen` evaluated
 * already: the modules it hasn't, and the CSS.
 */
const newBytes = (
  version: PreviewRefresh,
  seen: ReadonlySet<string> = new Set()
): number => {
  let bytes = version.css.length;
  for (const [address, size] of Object.entries(version.modules)) {
    if (!seen.has(address)) {
      bytes += size;
    }
  }
  return bytes;
};

/**
 * Takes the builds core pushes of the draft's revisions into one open
 * frame of its preview, opened at `opened`: `fallback` when that stands
 * in for the draft's page, which didn't build, until a build of a newer
 * write comes; `behind` when a newer
 * build of it is on its way, which may be of the same revision (built by
 * a newer release's compiler or kit).
 */
export class PreviewUpdates {
  readonly #host: PreviewUpdatesHost;
  /** The kit's files the frame's import map names: all a build may import. */
  readonly #kit: ReadonlySet<string>;
  /**
   * Where the frame's import map points each file of the App's packages,
   * by address, with its integrity: the files a build may load checked.
   */
  readonly #packages: Readonly<Record<string, string>>;
  #toFrame: FrameReceiver | undefined;
  /** The newest revision the watch told. */
  #wanted: number;
  /** The newest build pushed and not handed yet. */
  #pending: PreviewRefresh | undefined;
  /** The build the frame is handed now, while it loads it. */
  #inHand: PreviewRefresh | undefined;
  /**
   * What core pushed last of the draft's newest revision, a build or why
   * it didn't build: what the page says once the builds before it show.
   */
  #newest: { revision: number; built: PreviewBuilt } | undefined;
  #closed = false;
  /** The build the frame is trying now, while it is handed one. */
  #trying: PreviewAt | undefined;
  /** Whether the frame reported a problem while trying the build it is handed. */
  #troubled = false;
  #health: PreviewHealth = "healthy";
  /** The build the frame shows: the last that rendered. */
  #applied: PreviewRefresh;
  #evaluated: Evaluated;
  /**
   * What the frame took since it started, which bounds it (spec 18.1):
   * the versions it evaluated code of (`previewResetRevisions`), and the
   * bytes of every module it evaluated and every CSS
   * (`previewResetBytes`). A browser never frees a module it evaluated.
   */
  readonly #taken = { revisions: 0, bytes: 0 };

  constructor(
    opened: PreviewRefresh,
    host: PreviewUpdatesHost,
    {
      fallback = false,
      behind = false,
    }: { fallback?: boolean; behind?: boolean } = {}
  ) {
    if (behind) {
      this.#health = "behind";
    }
    if (fallback) {
      this.#health = "fallback";
    }
    this.#applied = opened;
    this.#host = host;
    this.#kit = new Set(opened.kit);
    this.#packages = opened.packages;
    this.#wanted = opened.revision;
    const modules = Object.keys(opened.modules);
    this.#evaluated = {
      visit: 0,
      seen: new Set(modules),
      running: new Set(modules),
    };
    this.#taken.bytes = newBytes(opened);
  }

  /** The revision the frame shows: the build that rendered last's. */
  get #shown(): number {
    return this.#applied.revision;
  }

  /** What the preview shows besides the page now (`PreviewHealth`). */
  get health(): PreviewHealth {
    return this.#health;
  }

  /** The frame's receiver, once it handed it over: then whatever was pushed since. */
  follow(toFrame: FrameReceiver): void {
    if (this.#toFrame !== undefined || this.#closed) {
      return;
    }
    this.#toFrame = toFrame;
    void this.#run();
  }

  /** The watch says the draft is at `revision` now: its build is on its way. */
  revise(revision: number): void {
    if (revision <= this.#wanted) {
      return;
    }
    this.#wanted = revision;
    // Behind while a newer revision is on its way, unless something is
    // wrong: that says more.
    if (revision > this.#shown && this.#health === "healthy") {
      this.#say("behind");
    }
  }

  /**
   * Core pushed what it settled of the draft at `revision` (`built`): a
   * build the frame takes, unless it shows it or a newer one already; or
   * why it didn't build, which the page says while it is the newest.
   */
  built(revision: number, built: PreviewBuilt): void {
    if (this.#closed) {
      return;
    }
    this.revise(revision);
    if (revision >= (this.#newest?.revision ?? revision)) {
      this.#newest = { revision, built };
    }
    if ("failed" in built) {
      if (revision < this.#wanted) {
        return;
      }
      if (unbuilt(built.failed)) {
        this.#say("fallback");
      } else if (this.#pending === undefined) {
        // Anything else (no page left, the App gone) leaves the frame
        // as it is, nothing more on its way.
        this.#say(this.#settled());
      }
      return;
    }
    const { refresh } = built;
    if (this.#older(refresh)) {
      return;
    }
    // A newer version of the App is the one to show: the frame starts
    // afresh on it, as a published App's page does on a new version. One
    // showing the draft's own changes takes a version swapped in.
    if (
      refresh.appVersion !== undefined &&
      this.#applied.appVersion !== undefined &&
      refresh.appVersion !== this.#applied.appVersion
    ) {
      this.#reset("version");
      return;
    }
    if (!this.#takes(refresh)) {
      if (revision >= this.#wanted && this.#pending === undefined) {
        this.#say(this.#settled());
      }
      return;
    }
    this.#pending = refresh;
    void this.#run();
  }

  /**
   * Whether `refresh` is older than what the frame shows, a push replayed
   * as the frame opened or one it is past: of an earlier revision, or, at
   * the same revision, of an earlier version of the App. A draft never
   * written stays at its first revision as versions go live under it, and
   * a version is numbered past every one before, a version restored too,
   * so at one revision the higher version is the newer build.
   */
  #older(refresh: PreviewRefresh): boolean {
    const shown = this.#applied;
    return (
      refresh.revision < shown.revision ||
      (refresh.revision === shown.revision &&
        refresh.appVersion !== undefined &&
        shown.appVersion !== undefined &&
        refresh.appVersion < shown.appVersion)
    );
  }

  /**
   * Whether the frame takes `refresh`: of a revision past the newest build
   * it has, waiting, loading or shown, or another build of that one's (a
   * newer release's, other code or the same on another kit, which the
   * frame then starts afresh on, `#cannotTake`). One it has already, a
   * replay as the page follows again, it doesn't take twice.
   */
  #takes(refresh: PreviewRefresh): boolean {
    const latest = this.#pending ?? this.#inHand ?? this.#applied;
    return refresh.revision === latest.revision
      ? refresh.entry !== latest.entry ||
          refresh.kit.some((module) => !this.#kit.has(module)) ||
          !this.#namesPackages(refresh)
      : refresh.revision > latest.revision;
  }

  /**
   * Whether the frame's import map points every file of the App's
   * packages `version` loads where `version` names it, with its integrity.
   */
  #namesPackages(version: PreviewRefresh): boolean {
    return Object.entries(version.packages).every(
      ([address, name]) => this.#packages[address] === name
    );
  }

  /**
   * What the page says once a build shows with no problem of its own: that
   * it stands in for the newest revision while what core pushed of that,
   * past the one shown, is that it didn't build (`#newest`), else healthy.
   */
  #shownHealth(): PreviewHealth {
    const newest = this.#newest;
    return newest !== undefined &&
      newest.revision > this.#shown &&
      "failed" in newest.built &&
      unbuilt(newest.built.failed)
      ? "fallback"
      : "healthy";
  }

  /** What the page says once nothing more is on its way: what was wrong still is. */
  #settled(): PreviewHealth {
    return this.#health === "behind" ? "healthy" : this.#health;
  }

  /** The frame reported a problem. */
  problem(): void {
    // Raised while the frame tries a build: that build has it, even
    // once it is applied (it rendered nothing, or logged an error).
    if (this.#trying !== undefined) {
      this.#troubled = true;
    } else if (this.#health === "fallback") {
      // The version standing in has its own problems: the newer one that
      // doesn't work is still what there is to fix.
      return;
    }
    this.#say("problem");
  }

  /**
   * The build of the page code the frame runs now (`PreviewAt`): the
   * one it is trying while it is handed a build (its first render and
   * mount effects run then, and its failure is reported before the frame
   * answers and the page swaps back), or else the one it shows. What the
   * frame calls and reports names it, so core runs each call on exactly
   * that build, a version of the App on that version's own code, and
   * files a problem, or a page seen, only under the draft's own
   * revision: a build that failed fails that revision's check, and an
   * earlier page's never does.
   */
  runningAt(): PreviewAt {
    return this.#trying ?? shownAt(this.#applied);
  }

  /** Stops following: the frame is gone. */
  close(): void {
    this.#closed = true;
  }

  #say(health: PreviewHealth): void {
    if (!this.#closed && health !== this.#health) {
      this.#health = health;
      this.#host.health(health);
    }
  }

  /** Hands the frame the newest build pushed until none is waiting: one at a time. */
  async #run(): Promise<void> {
    if (
      this.#inHand !== undefined ||
      this.#toFrame === undefined ||
      this.#pending === undefined
    ) {
      return;
    }
    try {
      while (!this.#closed && this.#pending !== undefined) {
        const build = this.#pending;
        this.#pending = undefined;
        this.#inHand = build;
        // oxlint-disable-next-line no-await-in-loop -- one build at a time
        if (!(await this.#hand(build))) {
          return;
        }
      }
    } finally {
      this.#inHand = undefined;
      // Nothing more on its way: the frame shows what there is to show.
      if (this.#health === "behind" && this.#wanted <= this.#shown) {
        this.#say("healthy");
      }
    }
  }

  /**
   * Hands the frame `update`, and the last version that rendered back
   * should it fail to render: false once the frame is started afresh.
   */
  async #hand(update: PreviewRefresh): Promise<boolean> {
    const cannot = this.#cannotTake(update);
    if (cannot !== undefined) {
      this.#reset(cannot);
      return false;
    }
    // A new visit (code the frame left), which evaluates
    // every module again, those no write changed too, at addresses the
    // frame never evaluated.
    const anew = this.#visitFor(update) !== this.#evaluated;
    this.#trying = shownAt(update);
    this.#troubled = false;
    let answer = await this.#load(update);
    this.#trying = undefined;
    if (this.#closed) {
      return false;
    }
    if (answer === "failed" && anew) {
      // A module no write changed may not evaluate twice (one defining a
      // custom element, say), and the browser keeps that error at its
      // address for every later import: only a fresh start loads it
      // again. A failure in the same visit is in code a write changed:
      // the agent's to fix, the frame kept.
      this.#reset("frame");
      return false;
    }
    if (answer === "broken") {
      // What rendered last, back, keeping what the page holds.
      const back = this.#cannotTake(this.#applied);
      if (back !== undefined) {
        this.#reset(back);
        return false;
      }
      answer =
        (await this.#load(this.#applied)) === "applied" ? "failed" : "reset";
      if (this.#closed) {
        return false;
      }
    }
    if (answer === "reset") {
      this.#reset("frame");
      return false;
    }
    if (answer !== "applied") {
      // Not taken: the frame shows the last version that worked.
      this.#say("fallback");
      return !this.#closed;
    }
    const moved = update.revision !== this.#shown;
    this.#applied = update;
    if (moved) {
      this.#host.moved(shownAt(update));
    }
    this.#host.pages?.(update.pages ?? [], update.sampleData);
    // Once an update shows without a problem of its own, what the newest
    // revision's push says (`#shownHealth`): one it reported as it came in
    // keeps its problem.
    if (!this.#troubled) {
      this.#say(this.#shownHealth());
    }
    return true;
  }

  /**
   * Why the frame can't take `version` as it is, if it can't
   * (`PreviewReset`): a kit file its import map doesn't name, a file of
   * the App's packages it names no integrity for, or another, or one at a
   * new visit's address, or past what one frame takes.
   */
  #cannotTake(version: PreviewRefresh): PreviewReset | undefined {
    if (!version.kit.every((module) => this.#kit.has(module))) {
      return "kit";
    }
    if (!this.#namesPackages(version)) {
      return "packages";
    }
    const into = this.#visitFor(version);
    // A new visit loads the build's modules at addresses of its own, and
    // the files of the App's packages they import relative to them too:
    // addresses the import map names no integrity for, which core refuses.
    if (into !== this.#evaluated && Object.keys(version.packages).length > 0) {
      return "packages";
    }
    const { seen } = into;
    const evaluates = Object.keys(version.modules).some(
      (address) => !seen.has(address)
    );
    const { revisions, bytes } = this.#taken;
    return revisions + (evaluates ? 1 : 0) <=
      platformLimits.previewResetRevisions &&
      bytes + newBytes(version, seen) <= platformLimits.previewResetBytes
      ? undefined
      : "full";
  }

  /** Whether `version` would run code the frame evaluated and left. */
  #leaves(version: PreviewRefresh): boolean {
    const { seen, running } = this.#evaluated;
    return Object.keys(version.modules).some(
      (address) => seen.has(address) && !running.has(address)
    );
  }

  /**
   * The evaluation the frame imports `version` in: a new one when it
   * would run code it left.
   */
  #visitFor(version: PreviewRefresh): Evaluated {
    return this.#leaves(version)
      ? {
          visit: this.#evaluated.visit + 1,
          seen: new Set(),
          running: new Set(),
        }
      : this.#evaluated;
  }

  /** Hands the frame `version`, counting what it evaluates. */
  async #load(version: PreviewRefresh): Promise<PreviewApplied> {
    const toFrame = this.#toFrame;
    if (toFrame === undefined || this.#closed) {
      return "reset";
    }
    const into = this.#visitFor(version);
    const modules = Object.keys(version.modules);
    // Only a version that evaluates code counts toward its versions: what
    // the frame holds grows with that alone. The version swapped back for
    // one that failed to render counts too, as it evaluates its modules
    // anew, at a visit of their own.
    if (modules.some((address) => !into.seen.has(address))) {
      this.#taken.revisions += 1;
    }
    this.#taken.bytes += newBytes(version, into.seen);
    // Whatever it answers, its modules are in the frame's module map now:
    // those that evaluated, and those that failed to.
    const seen = new Set([...into.seen, ...modules]);
    let answer: PreviewApplied;
    try {
      answer = await toFrame({
        entry: version.entry,
        visit: into.visit,
        css: version.css,
      });
    } catch {
      // The frame's bridge is gone: the frame is stopped as it is.
      this.#closed = true;
      return "reset";
    }
    // What it registered with Refresh: an update that evaluated, whether
    // it rendered or not; one that didn't registers nothing.
    const registered = answer === "applied" || answer === "broken";
    this.#evaluated = {
      visit: into.visit,
      seen,
      running: registered ? new Set(modules) : into.running,
    };
    return answer;
  }

  #reset(why: PreviewReset): void {
    if (!this.#closed) {
      this.#closed = true;
      this.#host.reset(why);
    }
  }
}
