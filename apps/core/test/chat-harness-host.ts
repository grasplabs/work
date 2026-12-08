import type { Storage, StorageWrite, Wake } from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";

import type { AgentConversation } from "../src/agent-conversation.ts";
import { piTablePrefix } from "../src/chat-entries.ts";
import { ChatHarness } from "../src/chat-harness.ts";
import type {
  ChatHost,
  HeldStepCalls,
  TurnRequest,
} from "../src/chat-harness.ts";
import type { ChatSession } from "../src/chat-session.ts";
import { turnScopeOf } from "../src/chat-turn.ts";
import { codeRuntime } from "../src/code-mode.ts";
import type { CodeRunStatus } from "../src/code-run-statuses.ts";
import { withOwnObject } from "../src/durable-objects.ts";
import { forgettingSettledCalls } from "../src/settled-calls.ts";
import type { ChatTurn } from "../src/turn-records.ts";
import { conversationIn, model } from "./agent-chat.ts";
import { objectIn } from "./loaded-object.ts";

// A chat's Harness opened by a test on a host of its own (chat-harness.ts
// `ChatHost`), inside the chat's object: its storage, its code runs and
// its pending write are the object's own (agent-conversation.ts), and
// its tools reach the object as the chat's do, but the host is the
// test's, so a test can hold a step of the turn at a point it chooses
// (`HostGates`) and see what the Harness asks of its host, with nothing
// of the object's own changed. The object's own Harness must not be open
// meanwhile: the test drives the chat through this one alone.

/** Where a test holds the Harness it opened, each as its host is asked. */
export interface HostGates {
  /** Before code run `runId` ends (`ChatOwn.endRun`). */
  endRun?: (runId: string, status: CodeRunStatus) => Promise<void>;
  /**
   * Once a commit of pi's is stored: a throw fails it to pi all the same,
   * as an object that restarts just then does (pi closes, and a Harness
   * opened again reads what was stored, `reopen`).
   */
  stored?: (batches: readonly (readonly StorageWrite[])[]) => void;
  /**
   * Before a commit of pi's is stored: a throw fails it to pi with nothing
   * of it stored, as an object that restarts just before it does.
   */
  storing?: (batches: readonly (readonly StorageWrite[])[]) => void;
  /**
   * Awaited before a commit of pi's is stored: the commit, and every one
   * pi makes after it, comes once it settles, as one slow to store does.
   */
  committing?: (batches: readonly (readonly StorageWrite[])[]) => Promise<void>;
  /**
   * The object's SQL as pi's storage blanks a settled script's calls in it
   * (settled-calls.ts), read at each open of the storage.
   */
  sql?: (sql: SqlStorage) => SqlStorage;
  /** What the Harness reaches besides the object's own env, such as connect. */
  env?: Partial<Env>;
  /** Before a turn's guard is read as it sets up (`ChatOwn.turnGuard`). */
  turnGuard?: () => Promise<void>;
  /**
   * Awaited once pi is open, as the object awaits its wake's write then
   * (agent-conversation.ts `#arm`), before the turn a restart cut short
   * is set up again (`ChatStart.opened`).
   */
  opened?: () => Promise<void>;
  /** As the Harness tells its object what to show (`ChatHost.show`). */
  shown?: (now: Parameters<ChatHost["show"]>[0]) => void;
  /** As the Harness hands its host work to keep up (`ChatHost.waitUntil`). */
  handed?: (work: Promise<unknown>) => void;
}

/** Whether `batches` hold a submission under a request ID starting `prefix`. */
export const submitsUnder = (
  batches: readonly (readonly StorageWrite[])[],
  prefix: string
): boolean =>
  batches.some((writes) =>
    writes.some(
      (write) =>
        write.type === "submission" &&
        write.value.requestId?.startsWith(prefix) === true
    )
  );

/** What the Harness asked of its test host, and the Harness itself. */
export interface HostedHarness {
  /** The Harness open now. */
  harness: () => ChatHarness;
  /**
   * Opens the Harness again over the same storage, as the object does
   * after a restart: closed first, whatever it held in memory gone, the
   * turn it cut short set up again (`ChatHarness.setUpStored`), then
   * resumed (`ChatHarness.resume`).
   */
  reopen: () => Promise<ChatHarness>;
  conversation: AgentConversation;
  /**
   * Waits for everything it handed the host to keep up (`waitUntil`):
   * never while its run waits on its person, which nothing ends but their
   * decision (`parked`).
   */
  settled: () => Promise<void>;
  /**
   * Waits until the chat waits on its person's decision, its run parked
   * on it (`ChatHarness.waitsOnPerson`): what was asked before keeps up.
   */
  parkedNow: () => Promise<void>;
  /** A turn of the chat's person asking `text`, as its object starts one. */
  request: (text: string) => Promise<TurnRequest>;
  /** How many notes of a decided write (`<decided>`) pi's log keeps. */
  decidedNotes: () => number;
  /** The wake the Harness last armed its host with, if any (`ChatHost.arm`). */
  armed: () => Wake | undefined;
  /** Each step the chat showed as how it stood changed (`ChatHost.heldChanged`). */
  shown: () => (HeldStepCalls | null)[];
  /** The words of the questions the chat last showed queued (`ChatHost.show`). */
  queued: () => string[];
  /** Whether the chat last showed a turn working (`ChatHost.show`), if it did. */
  running: () => boolean | undefined;
  /** Each step the chat said waits on its person (`ChatHost.parked`), in order. */
  parked: () => string[];
  /** The records of the turns it settled (`ChatHost.keepTurnRecord`), in order. */
  records: () => ChatTurn[];
  /** The words of each question a stop handed back (`ChatHost.dropped`), each once, in order. */
  dropped: () => string[];
  /** The object's SQL, to read what it keeps. */
  sql: SqlStorage;
  /** The object's keys, as pi's storage keeps its own among them. */
  kv: SyncKvStorage;
}

/**
 * `storage`, telling `gates` of each commit before it is stored
 * (`storing`) and once it is (`stored`).
 */
const gatedStorage = (storage: Storage, gates: HostGates): Storage =>
  new Proxy(storage, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property !== "commit") {
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      }
      const commit: Storage["commit"] = async (batches, receive, context) => {
        await gates.committing?.(batches);
        gates.storing?.(batches);
        const result = await target.commit(batches, receive, context);
        gates.stored?.(batches.slice(0, result.stored));
        return result;
      };
      return commit;
    },
  });

/**
 * Runs `test` with a Harness of the chat on `object`, opened on a host of
 * the test's (`HostGates`), closed after with all it started settled.
 */
export const withHostedHarness = async <T>(
  object: DurableObjectStub<ChatSession>,
  personId: string,
  gates: HostGates,
  test: (hosted: HostedHarness) => Promise<T>
): Promise<T> =>
  await runInDurableObject(object, async (instance, state) => {
    const conversation = conversationIn(instance);
    const ownEnv = withOwnObject(
      gates.env === undefined ? env : { ...env, ...gates.env },
      state,
      objectIn(instance)
    );
    const work: Promise<unknown>[] = [];
    const armed: Wake[] = [];
    const shown: (HeldStepCalls | null)[] = [];
    const parked: string[] = [];
    const records: ChatTurn[] = [];
    const dropped: string[] = [];
    const droppedIds = new Set<string>();
    let queued: string[] = [];
    let running: boolean | undefined;
    let opened: ChatHarness | undefined;
    const host: ChatHost = {
      storage: async () =>
        gatedStorage(
          forgettingSettledCalls(
            await openDurableObjectSqliteStorage(state.storage, {
              prefix: piTablePrefix,
            }),
            {
              sql: gates.sql?.(state.storage.sql) ?? state.storage.sql,
              kv: state.storage.kv,
            }
          ),
          gates
        ),
      arm: (wake) => {
        // The test wakes nothing: it waits for what it started, and reads
        // when the object would wake (`armed`).
        armed.push(wake);
      },
      waitUntil: (started) => {
        work.push(started);
        gates.handed?.(started);
      },
      keepTurnRecord: (record) => {
        records.push(record);
      },
      transcript: conversation.transcript,
      kept: () => {
        // Nobody follows the chat.
      },
      said: () => {
        // Nobody gathers what the turn said.
      },
      carried: () => {
        // The test's questions carry no files.
      },
      picture: async (): Promise<undefined> => {
        // The test's questions carry no pictures.
        await Promise.resolve();
      },
      show: (now) => {
        // Nobody follows the chat: only what it shows queued, and whether
        // it works, is kept.
        if (now.queued !== undefined) {
          queued = now.queued.map(({ text }) => text);
        }
        if (now.running !== undefined) {
          ({ running } = now);
        }
        gates.shown?.(now);
      },
      parked: (step) => {
        parked.push(step);
      },
      captured: async () => {
        // Nothing is delivered to the Brain.
      },
      heard: (held) => {
        conversation.heard(held);
      },
      // Each once, by its ID, as the chat's object keeps them
      // (chat-session.ts `handedBackKey`).
      dropped: (questions) => {
        for (const { id, text } of questions) {
          if (!droppedIds.has(id)) {
            droppedIds.add(id);
            dropped.push(text);
          }
        }
      },
      heldChanged: () => {
        // As a page following the chat reads it again.
        if (opened !== undefined) {
          shown.push(opened.heldStep());
        }
      },
      own: {
        openRun: (turnId, opening) =>
          conversation.runs.open(turnId, opening, codeRuntime(ownEnv)),
        runOf: (toolCallId) => conversation.runs.of(toolCallId),
        endRun: async (runId, status) => {
          await gates.endRun?.(runId, status);
          return await conversation.endTurnRun(personId, runId, status);
        },
        turnGuard: async (person) => {
          await gates.turnGuard?.();
          return await conversation.turnGuard(person);
        },
        write: conversation.write,
        keepHeldAnswer: (held, answered) => {
          const { event: _event, ...kept } = conversation.runs.keepHeldAnswer(
            held,
            answered
          );
          return kept;
        },
      },
    };
    const name = state.id.name ?? state.id.toString();
    // As the object opens it (`ChatHarness.start`): its wake armed once pi
    // is open, awaited as the object awaits its alarm's write, then the
    // turn a restart cut short, or a run parked on its person, set up again.
    const open = async (): Promise<ChatHarness> =>
      await ChatHarness.start(host, name, ownEnv, {
        alone: async (opening) => await opening(),
        opened: async (now) => {
          opened = now;
          host.arm(now.nextWake());
          await state.storage.getAlarm();
          await gates.opened?.();
        },
        lost: () => false,
        setUp: () => {
          // The test's host holds nothing against it.
        },
        failed: async (now) => {
          await now.close();
        },
      });
    let harness = await open();
    const reopen = async (): Promise<ChatHarness> => {
      await harness.close();
      await harness.closed;
      opened = undefined;
      harness = await open();
      return harness;
    };
    const parkedNow = async (): Promise<void> => {
      await vi.waitFor(
        () => {
          if (!harness.waitsOnPerson()) {
            throw new Error("The run doesn't wait on its person yet");
          }
        },
        { timeout: 20_000, interval: 20 }
      );
    };
    const settled = async (): Promise<void> => {
      // What settles may start more: until nothing is left.
      for (let done = 0; done < work.length;) {
        const now = work.length;
        // oxlint-disable-next-line no-await-in-loop -- until none is left
        await Promise.allSettled(work.slice(done, now));
        done = now;
      }
    };
    const request = async (text: string): Promise<TurnRequest> => ({
      turnId: crypto.randomUUID(),
      sentAt: Date.now(),
      scope: turnScopeOf(await conversation.turnChat(personId)),
      question: { text, model, files: [] },
      shared: false,
      personal: true,
      context: { skills: [] },
    });
    try {
      const decidedNotes = (): number =>
        state.storage.sql
          .exec<{ notes: number }>(
            `SELECT count(*) AS notes FROM ${piTablePrefix}entries WHERE json_extract(record, '$.kind') = 'grasp.note' AND record LIKE '%<decided%'`
          )
          .one().notes;
      return await test({
        harness: () => harness,
        decidedNotes,
        reopen,
        conversation,
        armed: () => armed.at(-1),
        shown: () => shown,
        queued: () => queued,
        running: () => running,
        parked: () => parked,
        records: () => records,
        dropped: () => dropped,
        sql: state.storage.sql,
        kv: state.storage.kv,
        settled,
        parkedNow,
        request,
      });
    } finally {
      // Closed first: a run parked on its person ends only with the
      // Harness then, as when its object stops.
      await harness.close();
      await settled();
    }
  });
