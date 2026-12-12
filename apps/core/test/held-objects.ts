// The classes core's test Worker runs in place of core's own
// (core-worker.ts), each loaded behind core's lazy shell as core's are
// (src/lazy-object.ts), so a test reaches its object as it reaches any of
// core's (loaded-object.ts).
// oxlint-disable max-classes-per-file -- the two classes core's tests run in place of core's own
import { BrainStore as CoreBrainStore } from "../src/brain-store.ts";
import { Clock as CoreClock, maintenanceTasks } from "../src/clock.ts";
import {
  alarmsRunByTests,
  everyTaskClock,
  heldClockTasks,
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
      ? maintenanceTasks
      : maintenanceTasks.filter(({ name }) => !heldClockTasks.has(name));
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
