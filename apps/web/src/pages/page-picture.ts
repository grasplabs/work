import type { PreviewCapture } from "@grasp-os/shared/app-review";
import { appPictureMaxBytes } from "@grasp-os/shared/apps";
import { functionErrors } from "@grasp-os/shared/functions";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";

import type { CoreConnection } from "../core-connection.ts";
import { unlessAborted, wait } from "../core.ts";
import { startFrame } from "./frame-start.ts";
import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { openFilePort } from "./page-files.ts";
import { openLinkPort } from "./page-links.ts";

// Takes an App's card picture (threat model in core's app-pictures.ts): the
// published version's own build in a frame of its own with no lease, its
// reads answered with samples core has the small model write, everything
// else refused. A problem the page reports means no picture.
//
// The frame sits in the viewport, see-through and behind the page: a frame
// out of view gets no animation frames, which the drawing waits for.

/** A laptop's screen. */
const pictureSize = { width: 1280, height: 800 };

/** How long the page's first reads are gathered into one call. */
const gatherMs = 300;

/** The page's first reads, and those their answers lead to. */
const batches = 2;

/** Lets the page's charts finish their entrances before it is drawn. */
const settleMs = 2000;

/** The whole picture, from opening the frame to its bytes: past it, no picture. */
const pictureMs = 60_000;

/** A PNG's signature, or a WebP's RIFF. */
const isPicture = (bytes: Uint8Array): boolean =>
  (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) ||
  (bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45);

/** Made-up answers of the queries `names`, by name; null when none could be written. */
export type WriteSamples = (
  names: readonly string[]
) => Promise<Readonly<Record<string, unknown>> | null>;

/**
 * The reads of a picture's page, answered in at most {@link batches}
 * calls of `write`. A query read again keeps its answer (a live list
 * re-reads its first page to pin it); one first read after the last call
 * began gets null.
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
      await wait(gatherMs);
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
    calls: (): number => calls,
    settled: async (): Promise<void> => {
      await Promise.allSettled(answers);
    },
    failed: (): boolean => failed,
  };
};

/** The name and kind a page's request names. */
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

const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw functionErrors.create("function.not_found");
};

const ignored = (): void => {
  // The frame stays on the App's first page.
};

const isSnapshotCallback = (
  value: unknown
): value is RpcStub<(snapshot: QuerySnapshotPush) => void> =>
  value instanceof RpcStub;

/** What a picture's frame reaches: its queries answered by `reads`, everything else refused. */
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

/** The bytes on the picture port, if they are a picture. */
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
 * The picture of `capture`'s build, its reads answered by `write`;
 * undefined however it fails or once {@link pictureMs} pass. The frame is
 * gone after either way.
 */
export const takePicture = async (
  capture: PreviewCapture,
  write: WriteSamples
): Promise<Uint8Array | undefined> => {
  const reads = pictureReads(write);
  let problem = false;
  const frame = pictureFrame();
  const stopped = new AbortController();
  const timer = setTimeout(() => {
    stopped.abort();
  }, pictureMs);
  const cleanups: (() => void)[] = [];
  const picture = new MessageChannel();
  const taken = async (): Promise<Uint8Array | undefined> => {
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
    await wait(settleMs, stopped.signal);
    for (let round = 0; round < batches; round += 1) {
      const begun = reads.calls();
      // oxlint-disable-next-line no-await-in-loop -- one batch after the other
      await reads.settled();
      // oxlint-disable-next-line no-await-in-loop -- its render after its answers
      await wait(settleMs, stopped.signal);
      if (reads.calls() === begun) {
        break;
      }
    }
    if (problem || reads.failed()) {
      return undefined;
    }
    const answered = Promise.withResolvers<unknown>();
    picture.port1.addEventListener("message", (event) => {
      answered.resolve(event.data);
    });
    picture.port1.start();
    picture.port1.postMessage("take");
    const bytes = pictureOf(await answered.promise);
    return problem ? undefined : bytes;
  };
  try {
    return await unlessAborted(taken(), stopped.signal);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    stopped.abort();
    for (const cleanup of cleanups) {
      cleanup();
    }
    picture.port1.close();
    frame.remove();
  }
};

/** Takes the picture of `capture` and hands it to core. Never rejects. */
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
