// The classes core's test Worker runs in place of core's own
// (core-worker.ts). BrainStore is the one class not behind core's lazy
// shell (src/platform/lazy-object.ts) in tests (`brainStoreShell`, exposing
// `object` for `loaded-object.ts`).
// oxlint-disable max-classes-per-file -- Clock, BrainStore and BrainStore's teardown shell
import { DurableObject } from "cloudflare:workers";

import { BrainStore as CoreBrainStore } from "../src/brain/store.ts";
import { Clock as CoreClock, maintenanceTasks } from "../src/clock/clock.ts";
import {
  alarmsRunByTests,
  everyTaskClock,
  heldClockTasks,
  isSkippingBrainStart,
  ownStoresMade,
} from "./brain-held.ts";

/**
 * Core's clock, but for the tasks that work the Brain's data
 * (brain-held.ts): all of them still on the one named `everyTaskClock`,
 * which only the clock's own tests reach.
 */
export class Clock extends CoreClock {
  protected override readonly clockTasks =
    this.ctx.id.name === everyTaskClock
      ? maintenanceTasks(this.ctx.storage.kv)
      : maintenanceTasks(this.ctx.storage.kv).filter(
          ({ name }) => !heldClockTasks.has(name)
        );
}

/** How long a held store's alarm waits before it sets itself again. */
const heldAlarmMs = 60 * 60 * 1000;

/**
 * Core's Brain store, but its own alarm works only while a test runs it
 * (brain-worked.ts `ownAlarmRun`, which `brainWorkedNow` runs too): fired
 * by the runtime on its own, it only sets itself again, so its work stays
 * due for a test to run.
 */
export class BrainStore extends CoreBrainStore {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { name } = ctx.id;
    if (name?.startsWith("person:") === true) {
      ownStoresMade.add(name);
    }
  }

  override async alarm(): Promise<void> {
    if ((alarmsRunByTests.get(this.ctx.id.name ?? "") ?? 0) > 0) {
      await super.alarm();
      return;
    }
    await this.ctx.storage.setAlarm(Date.now() + heldAlarmMs);
  }
}

/**
 * Shell around {@link BrainStore} for core's test Worker (`core-worker.ts`):
 * exposes `object` (for `loaded-object.ts`) and forwards every method on its
 * prototype like `lazyObject`, except when woken solely to delete an alarm
 * or bring an evicted store into memory for `reset()` (`isSkippingBrainStart`).
 * Then it skips `BrainStore`'s heavy constructor (SQLite migrations, R2 reads,
 * `#armQuietly`) and constructs it on demand only if a real method is later
 * called on the instance.
 */
export const brainStoreShell = (): typeof BrainStore => {
  class BrainStoreShell extends DurableObject<Env> {
    object: BrainStore | undefined;
    #ready: Promise<BrainStore> | undefined;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      if (!isSkippingBrainStart()) {
        this.object = new BrainStore(ctx, this.env);
      }
    }

    readonly made = async (): Promise<BrainStore> => {
      if (this.object !== undefined) {
        return this.object;
      }
      this.#ready ??= (async () => {
        try {
          const inner = new BrainStore(this.ctx, this.env);
          await this.ctx.blockConcurrencyWhile(async () => {
            // Waits for `BrainStore`'s own `blockConcurrencyWhile` to finish.
          });
          this.object = inner;
          return inner;
        } catch (error) {
          this.#ready = undefined;
          throw error;
        }
      })();
      return await this.#ready;
    };
  }

  for (
    let at: object | null = BrainStore.prototype;
    at !== null && at !== DurableObject.prototype && at !== Object.prototype;
    at = Reflect.getPrototypeOf(at)
  ) {
    for (const key of Reflect.ownKeys(at)) {
      const value: unknown = Reflect.getOwnPropertyDescriptor(at, key)?.value;
      if (
        key !== "constructor" &&
        typeof value === "function" &&
        !Object.hasOwn(BrainStoreShell.prototype, key)
      ) {
        Object.defineProperty(BrainStoreShell.prototype, key, {
          configurable: true,
          writable: true,
          value(this: BrainStoreShell, ...args: unknown[]): unknown {
            // Resolve the method on this store at call time, as lazyObject
            // does, so a test can drop the reply after a real commit.
            const call = (store: BrainStore): unknown => {
              const method: unknown = Reflect.get(store, key);
              if (typeof method !== "function") {
                throw new TypeError(`Missing Brain method ${String(key)}`);
              }
              return Reflect.apply(method, store, args);
            };
            if (this.object !== undefined) {
              return call(this.object);
            }
            return (async () => call(await this.made()))();
          },
        });
      }
    }
  }

  const shell: new (ctx: DurableObjectState, env: Env) => object =
    BrainStoreShell;
  // SAFETY: BrainStoreShell forwards every method of BrainStore onto its prototype.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return shell as typeof BrainStore;
};
