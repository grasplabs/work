import type { PreviewCapture } from "@grasp-os/shared/app-review";
import { appPictureMaxBytes } from "@grasp-os/shared/apps";
import { functionErrors } from "@grasp-os/shared/functions";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";

import type { CoreConnection } from "../core-connection.ts";
import { inTime } from "./frame-stages.ts";
import { startFrame } from "./frame-start.ts";
import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { openFilePort } from "./page-files.ts";
import { openLinkPort } from "./page-links.ts";

// The picture on an App's card (core's app-pictures.ts), taken in a
// builder's browser of the App's published version's own build, read-only
// and in a frame of its own, never a page they look at. The frame reaches
// nothing of core's (no lease): every read its page makes is answered here
// with records core had the small model make up for exactly the queries
// the page read, from what each declares it returns
// (`AppPreviewApi.pictureSamples`): the reads that come as the page first
// renders, gathered for a moment and answered with one call; any a first
// answer leads to, with a second; any after that, with nothing. A query
// read again (a live list pinning its page, say) keeps its answer. Its writes,
// streams, decisions, files, links and acts are refused, and a problem it
// reports means no picture: an App that breaks on made-up records keeps
// its card as it was, never an error screen on it. Its clock stands still
// (core's page-frame.ts, with five ports). It draws itself (@grasp-os/
// runtime's page-picture.ts) and hands the bytes back over the fifth port.
//
// It never shows: in view (a frame out of view gets no animation frames,
// which the drawing waits for) but see-through, behind the page, inert,
// hidden from screen readers, out of the tab order and of the page's
// layout. Loaded only when a picture is taken (card-picture.ts).

/** The size the frame lays its page out at: a laptop's screen. */
const pictureSize = { width: 1280, height: 800 };

/** How long the page's reads are gathered before their answers are asked for: one call for them all. */
const gatherMs = 300;

/** How many calls a picture's reads are answered with: the page's first, and those their answers led to. */
const batches = 2;

/** How long the page is left to settle before it is drawn: its charts' entrances end. */
const settleMs = 2000;

/** How long a picture may take to draw, from asking to answer, before it is dropped. */
const answerMs = 10_000;

/** Waits `ms`. */
const pause = async (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  setTimeout(resolve, ms, null);
  await promise;
};

/** The signatures a picture may start with: a PNG's, or a WebP's RIFF. */
const isPicture = (bytes: Uint8Array): boolean =>
  (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) ||
  (bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45);

/** Writes made-up answers of the queries `names`, by name; null when none could be. */
export type WriteSamples = (
  names: readonly string[]
) => Promise<Readonly<Record<string, unknown>> | null>;

/**
 * The reads of a picture's page, answered in at most {@link batches}
 * calls of `write`: each call gathers the queries first read in the
 * {@link gatherMs} after the first of them; a query read again keeps its
 * answer, and one first read after the last call began is answered with
 * nothing. `failed` once a call wrote nothing.
 */
export const pictureReads = (write: WriteSamples) => {
  let gathering: { names: Set<string>; answer: Promise<unknown> } | undefined;
  let calls = 0;
  let failed = false;
  const answers: Promise<unknown>[] = [];
  const answered = new Map<string, Promise<unknown>>();
  const ask = (): { names: Set<string>; answer: Promise<unknown> } => {
    calls += 1;
    const names = new Set<string>();
    const answer = (async () => {
      await pause(gatherMs);
      gathering = undefined;
      try {
        const written = await write([...names]);
        failed ||= written === null;
        return written;
      } catch {
        failed = true;
        return null;
      }
    })();
    answers.push(answer);
    return { names, answer };
  };
  return {
    /** The made-up answer of the query `name`: the same each read, and nothing past the last call. */
    answerOf: async (name: string): Promise<unknown> => {
      const known = answered.get(name);
      if (known !== undefined) {
        return await known;
      }
      if (gathering === undefined && calls >= batches) {
        return null;
      }
      gathering ??= ask();
      const { names, answer } = gathering;
      names.add(name);
      const its = (async (): Promise<unknown> => {
        const written = await answer;
        return typeof written === "object" &&
          written !== null &&
          Object.hasOwn(written, name)
          ? Reflect.get(written, name)
          : null;
      })();
      answered.set(name, its);
      return await its;
    },
    /** How many calls were begun. */
    calls: (): number => calls,
    /** Waits for every call begun so far. */
    settled: async (): Promise<void> => {
      await Promise.allSettled(answers);
    },
    /** Whether a call wrote nothing. */
    failed: (): boolean => failed,
  };
};

/** The name and kind a page's request names, or undefined for anything else. */
const referenceOf = (
  request: string
): { name: string; kind: unknown } | undefined => {
  try {
    const parsed: unknown = JSON.parse(request);
    if (typeof parsed !== "object" || parsed === null) {
      return undefined;
    }
    const reference: unknown = Reflect.get(parsed, "reference");
    if (typeof reference !== "object" || reference === null) {
      return undefined;
    }
    const name: unknown = Reflect.get(reference, "name");
    return typeof name === "string"
      ? { name, kind: Reflect.get(reference, "kind") }
      : undefined;
  } catch {
    return undefined;
  }
};

/** What a picture's frame is told of a write, a stream or a decision: no. */
const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw functionErrors.create("function.not_found");
};

/** What a picture's frame's address, guard and links come to: nothing. */
const ignored = (): void => {
  // Its address is the App's first page; it moves no other.
};

/** A stub the frame passed for a query's snapshots, which only this calls. */
const isSnapshotCallback = (
  value: unknown
): value is RpcStub<(snapshot: QuerySnapshotPush) => void> =>
  value instanceof RpcStub;

/**
 * What a picture's frame reaches: its reads answered by `reads` alone, as
 * core answers a call (`{ ok, value }`); everything else refused, and a
 * problem it reports told to `problem`. Its address is the App's first
 * page, and nothing it does moves another's.
 */
export const pictureTarget = (
  reads: Pick<ReturnType<typeof pictureReads>, "answerOf">,
  problem: () => void
): FrameTarget => {
  const answer = async (request: string) => {
    const reference = referenceOf(request);
    if (reference?.kind !== "query") {
      throw functionErrors.create("function.not_found");
    }
    return { ok: true, value: await reads.answerOf(reference.name) };
  };
  return {
    callFunction: async (request) => await answer(request),
    streamFunction: refused,
    cancelStream: refused,
    decide: refused,
    report: async () => {
      await Promise.resolve();
      problem();
    },
    watchQuery: async (request, onSnapshot) => {
      const result = await answer(request);
      if (isSnapshotCallback(onSnapshot)) {
        await onSnapshot({ revision: 1, result });
      }
      return {
        release: async () => {
          await Promise.resolve();
        },
      };
    },
    location: () => "/",
    navigated: ignored,
    follow: ignored,
    leaveGuard: ignored,
  };
};

/** The bytes a frame's answer on the picture port holds, if it is a picture. */
const pictureOf = (answer: unknown): Uint8Array | undefined => {
  if (typeof answer !== "object" || answer === null) {
    return undefined;
  }
  const bytes: unknown = Reflect.get(answer, "bytes");
  if (
    !(bytes instanceof ArrayBuffer) ||
    bytes.byteLength > appPictureMaxBytes
  ) {
    return undefined;
  }
  const picture = new Uint8Array(bytes);
  return isPicture(picture) ? picture : undefined;
};

/** The frame a picture is taken in: never seen, reached or laid out. */
const pictureFrame = (): HTMLIFrameElement => {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.inert = true;
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, {
    position: "fixed",
    insetBlockStart: "0",
    insetInlineStart: "0",
    width: `${pictureSize.width}px`,
    height: `${pictureSize.height}px`,
    border: "0",
    opacity: "0",
    pointerEvents: "none",
    zIndex: "-1",
  });
  return frame;
};

/**
 * Takes the picture of `capture`'s build in a frame of its own, its reads
 * answered by `write`, and answers its bytes; undefined however it fails,
 * the page reporting a problem or a call writing nothing included. The
 * frame is gone after.
 */
export const takePicture = async (
  capture: PreviewCapture,
  write: WriteSamples
): Promise<Uint8Array | undefined> => {
  const reads = pictureReads(write);
  let problem = false;
  const frame = pictureFrame();
  const stopped = new AbortController();
  const cleanups: (() => void)[] = [];
  const picture = new MessageChannel();
  try {
    document.body.append(frame);
    const started = await startFrame(frame, capture, stopped.signal, {
      ports: () => {
        const bridge = new MessageChannel();
        const files = new MessageChannel();
        const links = new MessageChannel();
        const acts = new MessageChannel();
        cleanups.push(
          openBridge(
            bridge.port1,
            pictureTarget(reads, () => {
              problem = true;
            }),
            () => {
              stopped.abort();
            }
          ),
          openFilePort(files.port1),
          openLinkPort(links.port1, undefined, {
            take: () => false,
            active: () => false,
            confirm: async () => await Promise.resolve(false),
            open: ignored,
          }),
          () => {
            acts.port1.close();
          }
        );
        return [
          bridge.port2,
          files.port2,
          links.port2,
          acts.port2,
          picture.port2,
        ];
      },
    });
    if (started !== "mounted") {
      return undefined;
    }
    // The page's reads, then what their answers lead to, then its settling.
    await pause(settleMs);
    for (let round = 0; round < batches; round += 1) {
      const begun = reads.calls();
      // oxlint-disable-next-line no-await-in-loop -- one batch after the other
      await reads.settled();
      // oxlint-disable-next-line no-await-in-loop -- its render after its answers
      await pause(settleMs);
      if (reads.calls() === begun) {
        break;
      }
    }
    if (problem || reads.failed()) {
      return undefined;
    }
    const { promise: answered, resolve: answer } =
      Promise.withResolvers<unknown>();
    picture.port1.addEventListener("message", (event) => {
      answer(event.data);
    });
    picture.port1.start();
    picture.port1.postMessage("take");
    const bytes = pictureOf(await inTime("mounted", answered, answerMs));
    return problem ? undefined : bytes;
  } catch {
    return undefined;
  } finally {
    stopped.abort();
    for (const cleanup of cleanups) {
      cleanup();
    }
    picture.port1.close();
    frame.remove();
  }
};

/**
 * Takes the picture of `capture` and hands it to core as its version's
 * (`AppsApi.setPicture`), its reads answered by core
 * (`AppPreviewApi.pictureSamples`) in the page's language. Never rejects:
 * whatever fails, the card keeps what it shows.
 */
export const pictureCard = async (
  core: CoreConnection,
  capture: PreviewCapture
): Promise<void> => {
  const { app, version } = capture;
  const language = document.documentElement.lang;
  try {
    const bytes = await takePicture(
      capture,
      async (names) =>
        await core.withSession(
          async (session) =>
            await session.apps.preview.pictureSamples(
              app,
              version,
              names,
              language
            )
        )
    );
    if (bytes !== undefined) {
      await core.withSession(
        async (session) => await session.apps.setPicture(app, version, bytes)
      );
    }
  } catch {
    // The card keeps what it shows; a later open tries again.
  }
};
