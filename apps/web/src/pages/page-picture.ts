import type { ValueDescriptor } from "@grasp-os/runtime/definition";
import {
  descriptorFromText,
  peopleFunctions,
  standInAnswer,
} from "@grasp-os/runtime/host";
import type { PreviewCapture } from "@grasp-os/shared/app-review";
import { appPictureMaxBytes } from "@grasp-os/shared/apps";
import { functionErrors } from "@grasp-os/shared/functions";
import { pageFrameMessage, pageFramePath } from "@grasp-os/shared/pages";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";

import { inTime, isMounted, readyOf, stage } from "./frame-stages.ts";
import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { openFilePort } from "./page-files.ts";
import { openLinkPort } from "./page-links.ts";

// The picture on an App's card (core's app-pictures.ts), taken in the
// builder's browser of the draft's build as it is now, in the background:
// a frame of its own, never the preview they look at, whose every read is
// answered here from what the build's queries declare they return
// (`standInAnswer`), never from any data. Nothing the frame asks reaches
// core: it has no lease, and its writes, streams, decisions, files, links
// and reports are refused or dropped here. Its clock stands still at the
// moment the made-up records count back from (core's page-frame.ts, with
// five ports). It draws itself (@grasp-os/runtime's page-picture.ts) and
// hands the bytes back over a fifth port; core keeps them as any picture
// a builder hands it.
//
// It never shows: in view (a frame out of view gets no animation frames,
// which the drawing waits for) but see-through, behind the page, inert,
// hidden from screen readers, out of the tab order and of the page's
// layout. Loaded only when a picture is taken (card-picture.ts).

/** The size the frame lays its page out at: a laptop's screen. */
const pictureSize = { width: 1280, height: 800 };

/** How long after the page mounted it is drawn: its charts' entrances end. */
const settleMs = 2000;

/** How long a picture may take, from asking to answer, before it is dropped. */
const answerMs = 10_000;

/** The signatures a picture may start with: a PNG's, or a WebP's RIFF. */
const isPicture = (bytes: Uint8Array): boolean =>
  (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) ||
  (bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45);

/** Each read's declared answer, by the name a page calls it by. */
export const contractsOf = (
  capture: Pick<PreviewCapture, "contracts">
): Map<string, ValueDescriptor | null> =>
  new Map([
    ...Object.values(peopleFunctions).map(
      ({ path, returns }) => [path, returns] as const
    ),
    ...Object.entries(capture.contracts).map(
      ([name, returns]) =>
        [
          name,
          returns === null ? null : descriptorFromText(JSON.stringify(returns)),
        ] as const
    ),
  ]);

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

/**
 * What a picture's frame reaches: its reads answered from `contracts`
 * alone, as core answers a call (`{ ok, value }`), a read nothing declares
 * with nothing; everything else refused, or dropped, here. Its address is
 * the App's first page, and nothing it does moves the preview's.
 */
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

export const pictureTarget = (
  contracts: ReadonlyMap<string, ValueDescriptor | null>,
  language: string
): FrameTarget => {
  const answer = (request: string) => {
    const reference = referenceOf(request);
    if (reference?.kind !== "query") {
      throw functionErrors.create("function.not_found");
    }
    return {
      ok: true,
      value: standInAnswer(
        reference.name,
        contracts.get(reference.name) ?? null,
        language
      ),
    };
  };
  return {
    callFunction: async (request) => {
      await Promise.resolve();
      return answer(request);
    },
    streamFunction: refused,
    cancelStream: refused,
    decide: refused,
    // A stand-in's failure is not the draft's: never its log, nor its agent's.
    report: async () => {
      await Promise.resolve();
    },
    watchQuery: async (request, onSnapshot) => {
      const result = answer(request);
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
 * Takes the picture of `capture`'s build in a frame of its own, and
 * answers its bytes; undefined however it fails. The frame is gone after.
 */
export const takePicture = async (
  capture: PreviewCapture
): Promise<Uint8Array | undefined> => {
  const contracts = contractsOf(capture);
  // The page's language, which the frame's own words speak too.
  const language = document.documentElement.lang;
  const frame = pictureFrame();
  const stopped = new AbortController();
  const cleanups: (() => void)[] = [];
  const frameWindow = () => frame.contentWindow;
  try {
    const load = crypto.randomUUID();
    const generation = crypto.randomUUID();
    let supported = true;
    const ready = stage(
      "ready",
      (message) => {
        const said = readyOf(message, frameWindow, load);
        supported = said?.supported ?? supported;
        return said !== undefined;
      },
      window,
      stopped.signal
    );
    frame.src = `${pageFramePath}?${new URLSearchParams({
      load,
      artifact: capture.artifact,
      token: capture.frameToken,
      lang: language,
    })}`;
    document.body.append(frame);
    await ready;
    if (!supported) {
      return undefined;
    }
    const bridge = new MessageChannel();
    const files = new MessageChannel();
    const links = new MessageChannel();
    const acts = new MessageChannel();
    const picture = new MessageChannel();
    cleanups.push(
      openBridge(bridge.port1, pictureTarget(contracts, language), () => {
        stopped.abort();
      }),
      openFilePort(files.port1),
      openLinkPort(links.port1, undefined, {
        take: () => false,
        active: () => false,
        confirm: async () => await Promise.resolve(false),
        open: ignored,
      }),
      () => {
        acts.port1.close();
        picture.port1.close();
      }
    );
    const expected = { load, artifact: capture.artifact, generation };
    const mounted = stage(
      "mounted",
      (message) => isMounted(message, frameWindow, expected),
      window,
      stopped.signal
    );
    frame.contentWindow?.postMessage(
      { type: pageFrameMessage, ...expected },
      "*",
      [bridge.port2, files.port2, links.port2, acts.port2, picture.port2]
    );
    await mounted;
    const { promise: settled, resolve: settle } = Promise.withResolvers<null>();
    const timer = setTimeout(settle, settleMs, null);
    cleanups.push(() => {
      clearTimeout(timer);
    });
    await settled;
    const { promise: answered, resolve: answer } =
      Promise.withResolvers<unknown>();
    picture.port1.addEventListener("message", (event) => {
      answer(event.data);
    });
    picture.port1.start();
    picture.port1.postMessage("take");
    return pictureOf(await inTime("mounted", answered, answerMs));
  } catch {
    return undefined;
  } finally {
    stopped.abort();
    for (const cleanup of cleanups) {
      cleanup();
    }
    frame.remove();
  }
};
