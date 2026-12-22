// oxlint-disable max-classes-per-file -- the run object classes the test Worker exports, one per host configuration
// The Worker the tests run against: a run object whose host resolves the
// test definitions, and nothing of Grasp.
import type {
  DefinitionIdentity,
  EventMatch,
  WorkflowDefinition,
  WorkflowDuration,
  WorkflowStep,
  WorkflowStepContext,
  WorkflowStepRollbackOptions,
} from "../src/contracts.ts";
import { NonRetryableError, namedError } from "../src/errors.ts";
import type { RunNotification } from "../src/notifications.ts";
import { WorkflowRun } from "../src/run.ts";
import type {
  AttemptLease,
  DeleteOutcome,
  StartCommand,
  StartOutcome,
} from "../src/run.ts";
import {
  busyFor,
  checkpoint,
  effect,
  handled,
  handledAt,
  tick,
  measuredClock,
  heardCommit,
  hostFences,
  hostNotifications,
  notifyFailures,
  notifyHangs,
  readLease,
  undone,
  witness,
} from "./outside.ts";
import {
  resultDefinitions,
  testMaxRunStreamBytes,
  testMaxStreamBytes,
} from "./result-definitions.ts";

const errorOf = (error: unknown): { name: string; message: string } =>
  error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "not an error", message: String(error) };

const declinedCard = (): Error =>
  namedError("PaymentError", "The card was declined");

/**
 * For steps whose failure is the point: no retry, so the failure is the
 * step's at once. Without it a failing step retries five times, over
 * minutes, as on Cloudflare.
 */
const once = { retries: { limit: 0, delay: 0 } };

/** A field of a run's params, as the test passed it. */
const paramOf = (params: unknown, field: string): unknown =>
  typeof params === "object" && params !== null && field in params
    ? Reflect.get(params, field)
    : undefined;

/** Waits `ms` on a timer of the definition's own, outside any step. */
const lag = async (ms: number): Promise<void> => {
  if (ms > 0) {
    await scheduler.wait(ms);
  }
};

/** The `duration` in a run's params, or `fallback`. */
const durationIn = (
  params: unknown,
  fallback: WorkflowDuration
): WorkflowDuration => {
  const duration = paramOf(params, "duration");
  if (typeof duration !== "number" && typeof duration !== "string") {
    return fallback;
  }
  // SAFETY: whatever the test passed, unchecked here: the engine is what
  // checks it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return duration as WorkflowDuration;
};

/** Grasp's transport shape: a call's rejection, turned into a value. */
const settled = async (
  call: () => Promise<unknown>
): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> => {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
};

/** An object with no prototype: `String()` of it throws. */
const unprintableValue = (): unknown => {
  const value: unknown = Object.create(null);
  return value;
};

/** Larger than a SQLite value, with a name that isn't a string. */
export const oversizedMessageBytes = 3 * 1024 * 1024;
const oversizedError = (): Error => {
  const error = new Error("é".repeat(oversizedMessageBytes / 2));
  Reflect.set(error, "name", 7);
  return error;
};

/**
 * A step's rollback that undoes it outside, as the params say: `undo`
 * names the one whose every attempt fails, `flaky` the one whose first
 * attempt fails (it gets one retry, at once, or an hour later with
 * `undoDelay: "1 hour"`), `nested` the one that calls the step API.
 */
const undoing = (
  instanceId: string,
  payload: unknown,
  label: string,
  step: WorkflowStep
): WorkflowStepRollbackOptions => ({
  rollback: async (context) => {
    await undone(instanceId, label, context);
    if (paramOf(payload, "undo") === label) {
      throw new NonRetryableError(`${label} can't be undone`);
    }
    if (paramOf(payload, "flaky") === label && context.attempt === 1) {
      throw namedError("FlakyError", `undoing ${label} failed once`);
    }
    if (paramOf(payload, "nested") === label) {
      await step.do("inside", () => "never");
    }
  },
  rollbackConfig: {
    retries: {
      limit: 1,
      delay: paramOf(payload, "undoDelay") === "1 hour" ? "1 hour" : 0,
    },
  },
});

/** Rollback options a definition passes, as the params' `shape` names. */
const rollbackShapes: Record<string, unknown> = {
  null: null,
  text: "undo",
  "no rollback": { rollbackConfig: {} },
  "rollback not a function": { rollback: "undo" },
  "unknown setting": { rollback: () => "undone", undo: true },
  "sensitive rollback": {
    rollback: () => "undone",
    rollbackConfig: { sensitive: "output" },
  },
  "zero timeout": { rollback: () => "undone", rollbackConfig: { timeout: 0 } },
  "config not an object": { rollback: () => "undone", rollbackConfig: 5 },
};

/**
 * The steps the `redeployed` definition calls after its wait for "go",
 * which a test changes under a run as a deploy would: its fingerprint is
 * their names.
 */
export const redeployedSteps = { names: ["ship"] };

/**
 * A step with a rollback, a wait for "go", then `redeployedSteps` as they
 * are now.
 */
const redeployed = (): WorkflowDefinition => {
  const { names } = redeployedSteps;
  return {
    fingerprint: names.join(" > "),
    run: async ({ instanceId, payload }, step) => {
      // Before any step: a test can hold the run's first activation here.
      await checkpoint(instanceId, "redeployed");
      const receipts = [
        await step.do(
          "charge",
          async (context) => await effect(instanceId, "charge", context),
          undoing(instanceId, payload, "charge", step)
        ),
      ];
      await step.waitForEvent("go", { type: "go" });
      for (const name of names) {
        receipts.push(
          // oxlint-disable-next-line no-await-in-loop -- steps in order
          await step.do(
            name,
            async (context) => await effect(instanceId, name, context)
          )
        );
      }
      return receipts;
    },
  };
};

export const definitions: Record<string, WorkflowDefinition> = {
  // Steps that register rollbacks, and one that doesn't. With `wait`, the
  // run then waits for a "confirm" event; with `fail`, a last step fails,
  // uncaught, after its effect; with `flakyReserve`, the first step's
  // first attempt fails, and it has one retry. Each rollback undoes its
  // step outside.
  compensated: {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      const undo = (label: string): WorkflowStepRollbackOptions =>
        undoing(instanceId, payload, label, step);
      const flakyReserve = paramOf(payload, "flakyReserve") === true;
      const reserving = async (
        context: WorkflowStepContext
      ): Promise<string> => {
        const receipt = await effect(instanceId, "reserve", context);
        if (flakyReserve && context.attempt === 1) {
          throw namedError("FlakyError", "reserving failed once");
        }
        return receipt;
      };
      const reserve = flakyReserve
        ? await step.do(
            "reserve",
            { retries: { limit: 1, delay: 0 } },
            reserving,
            undo("reserve")
          )
        : await step.do("reserve", reserving, undo("reserve"));
      const charge = await step.do(
        "charge",
        once,
        async (context) => await effect(instanceId, "charge", context),
        undo("charge")
      );
      await step.do(
        "notify",
        async (context) => await effect(instanceId, "notify", context)
      );
      if (paramOf(payload, "wait") === true) {
        await step.waitForEvent("confirm", { type: "confirm" });
      }
      if (paramOf(payload, "fatal") === true) {
        // A result no journal can keep: the run ends at once, as on
        // Cloudflare, rolling back nothing.
        await step.do("fatal", () => Symbol("unkeepable"));
      }
      if (paramOf(payload, "fail") === true) {
        await step.do(
          "ship",
          once,
          async (context) => {
            await effect(instanceId, "ship", context);
            throw namedError("ShippingError", "No courier came");
          },
          undo("ship")
        );
      }
      return { reserve, charge };
    },
  },
  // A step with a rollback called from inside another step's callback,
  // then a step that fails, uncaught: a replay returns the outer step's
  // result without calling its callback, so it never gets that rollback
  // back.
  "nested-rollback": {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      await step.do(
        "outer",
        async () =>
          await step.do(
            "inner",
            async (context) => await effect(instanceId, "inner", context),
            undoing(instanceId, payload, "inner", step)
          )
      );
      await step.do("fail", once, () => {
        throw namedError("ShippingError", "No courier came");
      });
    },
  },
  // Two steps with rollbacks, a wait outside any step between them that the
  // test can hold, then a step that fails, uncaught: a replay held there
  // hasn't got the second's rollback back. With `throwOnReplay`, the wait
  // throws the second time it is reached: the first replay's. With
  // `plainSecond`, the second registers none, so a replay held there has
  // every rollback back.
  "gated-rollback": {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      await step.do(
        "first",
        async (context) => await effect(instanceId, "first", context),
        undoing(instanceId, payload, "first", step)
      );
      const reached = await checkpoint(instanceId, "gate");
      if (paramOf(payload, "throwOnReplay") === true && reached === 2) {
        // Code outside any step that fails this once: a fetch, say.
        throw new Error("The gate failed this time");
      }
      const second = async (context: WorkflowStepContext): Promise<string> =>
        await effect(instanceId, "second", context);
      await (paramOf(payload, "plainSecond") === true
        ? step.do("second", second)
        : step.do(
            "second",
            second,
            undoing(instanceId, payload, "second", step)
          ));
      await step.do("fail", once, () => {
        throw namedError("ShippingError", "No courier came");
      });
    },
  },
  // A wait outside any step the test can hold (a replay can't get the
  // rollback back before it), a step with a rollback, then a step that
  // fails, uncaught; both steps time out in 100 ms, so each fits in a
  // short handler budget beside the other.
  "quick-gated": {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      const quick = { retries: { limit: 0, delay: 0 }, timeout: 100 };
      await checkpoint(instanceId, "gate");
      await step.do(
        "first",
        quick,
        async (context) => await effect(instanceId, "first", context),
        undoing(instanceId, payload, "first", step)
      );
      await step.do("fail", quick, () => {
        throw namedError("ShippingError", "No courier came");
      });
    },
  },
  // A step whose rollback options are the params' `shape`; the author
  // catches what the call throws.
  "rollback-shapes": {
    run: async (event, step) => {
      const shape = paramOf(event.payload, "shape");
      try {
        const result: unknown = await Reflect.apply(step.do, step, [
          "shaped",
          () => "ran",
          rollbackShapes[String(shape)],
        ]);
        return result;
      } catch (error) {
        return { caught: errorOf(error) };
      }
    },
  },
  // Two steps, each an outside effect; the run returns both receipts.
  orders: {
    run: async (event, step) => {
      const charge = await step.do(
        "charge",
        async (context) => await effect(event.instanceId, "charge", context)
      );
      const ship = await step.do(
        "ship",
        async (context) => await effect(event.instanceId, "ship", context)
      );
      return { charge, ship };
    },
  },
  // A step that fails after its effect; the author catches the failure.
  declined: {
    run: async (event, step) => {
      let declined: { name: string; message: string } | undefined;
      try {
        await step.do("charge", once, async (context) => {
          await effect(event.instanceId, "charge", context);
          throw declinedCard();
        });
      } catch (error) {
        declined = errorOf(error);
      }
      const notified = await step.do(
        "notify",
        async (context) => await effect(event.instanceId, "notify", context)
      );
      return { declined, notified };
    },
  },
  // A step's failure the author doesn't catch ends the run.
  uncaught: {
    run: async (event, step) => {
      await step.do("charge", once, async (context) => {
        await effect(event.instanceId, "charge", context);
        throw declinedCard();
      });
      return "unreachable";
    },
  },
  // The same name twice: two occurrences, two keys.
  repeats: {
    run: async (event, step) => {
      const first = await step.do(
        "send",
        async (context) => await effect(event.instanceId, "send", context)
      );
      const second = await step.do(
        "send",
        async (context) => await effect(event.instanceId, "send", context)
      );
      return [first, second];
    },
  },
  // An author who catches everything and acts in catch and finally.
  catcher: {
    run: async (event, step) => {
      try {
        await step.do(
          "held",
          async (context) => await effect(event.instanceId, "held", context)
        );
      } catch {
        witness(event.instanceId, "caught");
      } finally {
        witness(event.instanceId, "finally");
      }
      return await step.do(
        "after",
        async (context) => await effect(event.instanceId, "after", context)
      );
    },
  },
  // A definition that waits between two steps on something unjournaled.
  pauses: {
    run: async (event, step) => {
      await step.do(
        "first",
        async (context) => await effect(event.instanceId, "first", context)
      );
      await checkpoint(event.instanceId, "between");
      try {
        return await step.do(
          "second",
          async (context) => await effect(event.instanceId, "second", context)
        );
      } finally {
        witness(event.instanceId, "finally");
      }
    },
  },
  // A definition that waits after its last step, then returns how many
  // times any activation reached that point.
  tail: {
    run: async (event, step) => {
      await step.do(
        "only",
        async (context) => await effect(event.instanceId, "only", context)
      );
      return await checkpoint(event.instanceId, "end");
    },
  },
  // Thrown values that can't be printed, or are far too long to keep, in
  // a step and in the definition's own body.
  "bare-in-step": {
    run: async (_event, step) =>
      await step.do("bare", once, () => {
        throw unprintableValue();
      }),
  },
  "bare-in-body": {
    run: async () => {
      await Promise.resolve();
      throw unprintableValue();
    },
  },
  "huge-in-step": {
    run: async (_event, step) =>
      await step.do("huge", once, () => {
        throw oversizedError();
      }),
  },
  "huge-in-body": {
    run: async () => {
      await Promise.resolve();
      throw oversizedError();
    },
  },
  // What the definition is given, as it saw it.
  echo: {
    run: async (event) =>
      await Promise.resolve({
        payload: event.payload,
        timestamp: event.timestamp,
        instanceId: event.instanceId,
        workflowName: event.workflowName,
        // Whether the event has the field at all, as a run a schedule
        // didn't start has none.
        scheduled: "schedule" in event,
        schedule: event.schedule ?? null,
      }),
  },
  // As many `do` steps as the params' `steps` say, one after another.
  "many-steps": {
    run: async (event, step) => {
      const steps = paramOf(event.payload, "steps");
      let done = 0;
      for (let index = 0; index < Number(steps); index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- steps run one after another
        done += await step.do(`step ${index}`, () => 1);
      }
      return done;
    },
  },
  // A step called with the config in the params, as an author passing
  // whatever they were given would: refused or run, never run otherwise.
  misconfigured: {
    run: async (event, step) => {
      const config: unknown = paramOf(event.payload, "config");
      const result: unknown = await Reflect.apply(step.do, step, [
        "configured",
        config,
        () => "ran",
      ]);
      return result;
    },
  },
  // A step configured by the params' `config` (or with none) that fails
  // its first `fails` attempts, as `failure` says; the author catches what
  // it throws in the end.
  retrying: {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      const fails = paramOf(payload, "fails");
      const failure = paramOf(payload, "failure");
      const config: unknown = paramOf(payload, "config");
      const work = async (context: WorkflowStepContext): Promise<unknown> => {
        const receipt = await effect(instanceId, "flaky", context);
        if (typeof fails === "number" && context.attempt <= fails) {
          if (failure === "non-retryable") {
            throw new NonRetryableError(`attempt ${context.attempt} failed`);
          }
          if (failure === "prefixed") {
            throw new Error(
              `NonRetryableError: attempt ${context.attempt} failed`
            );
          }
          throw namedError("FlakyError", `attempt ${context.attempt} failed`);
        }
        return { receipt, attempt: context.attempt, config: context.config };
      };
      try {
        const result: unknown = await Reflect.apply(
          step.do,
          step,
          config === undefined ? ["flaky", work] : ["flaky", config, work]
        );
        return result;
      } catch (error) {
        return { caught: errorOf(error) };
      }
    },
  },
  // A step whose retry delay a function says: what the params' `delay`
  // holds, or a throw for "throw"; backed off as the params' `backoff`
  // says ("exponential"), else constant.
  "dynamic-delay": {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      const said: unknown = paramOf(payload, "delay");
      try {
        return await step.do(
          "flaky",
          {
            retries: {
              limit: 3,
              backoff:
                paramOf(payload, "backoff") === "exponential"
                  ? "exponential"
                  : "constant",
              delay: async ({ ctx, error }) => {
                witness(instanceId, `asked-${ctx.attempt}-${error.name}`);
                if (said === "throw") {
                  throw new Error("no delay today");
                }
                if (said === "hold") {
                  // Held by the test: as long as it likes.
                  await checkpoint(instanceId, "delay");
                  witness(instanceId, "delay-answered");
                  return "1 second";
                }
                // SAFETY: whatever the test passed, unchecked here: the
                // engine is what checks it.
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion
                return said as WorkflowDuration;
              },
            },
          },
          async (context) => {
            await effect(instanceId, "flaky", context);
            throw namedError("FlakyError", `attempt ${context.attempt} failed`);
          }
        );
      } catch (error) {
        return { caught: errorOf(error) };
      }
    },
  },
  // A step whose config the params give: `first` in the first activation,
  // `later` in every later one. It always fails.
  reconfigured: {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      const first = (await checkpoint(instanceId, "config")) === 1;
      const config: unknown = paramOf(payload, first ? "first" : "later");
      const result: unknown = await Reflect.apply(step.do, step, [
        "flaky",
        config,
        async (context: WorkflowStepContext) => {
          await effect(instanceId, "flaky", context);
          throw namedError("FlakyError", `attempt ${context.attempt} failed`);
        },
      ]);
      return result;
    },
  },
  // A step that times out after a second and retries a second later. Each
  // activation passes a checkpoint first, so the test can hold the one
  // the retry's alarm starts.
  hung: {
    run: async (event, step) => {
      const { instanceId } = event;
      await checkpoint(instanceId, "activation");
      return await step.do(
        "hung",
        {
          retries: { limit: 1, delay: "1 second", backoff: "constant" },
          timeout: "1 second",
        },
        async (context) => {
          const receipt = await effect(instanceId, "hung", context);
          // The callback's own code, once its answer came: it runs for an
          // attempt that timed out too, and is seen to.
          witness(instanceId, `answered-${context.attempt}`);
          return receipt;
        }
      );
    },
  },
  // A step whose callback, held past its timeout, then calls the step API
  // itself; the author catches the timeout and, once the test lets it,
  // makes a step of the same name of its own.
  lingers: {
    run: async (event, step) => {
      const { instanceId } = event;
      let caught: { name: string; message: string } | undefined;
      try {
        await step.do(
          "lingering",
          { retries: { limit: 0, delay: 0 }, timeout: "1 second" },
          async (context) => {
            await effect(instanceId, "lingering", context);
            const late = Promise.all([
              step.do(
                "nested",
                async (inner) => await effect(instanceId, "nested", inner)
              ),
              step.sleep("nested-nap", "1 hour"),
            ]);
            witness(instanceId, "called");
            await late;
            witness(instanceId, "late-answered");
          }
        );
      } catch (error) {
        caught = errorOf(error);
      }
      await checkpoint(instanceId, "after");
      const nested = await step.do(
        "nested",
        async (context) => await effect(instanceId, "nested", context)
      );
      return { caught, nested };
    },
  },
  // A step whose callback runs past its 1 ms timeout without awaiting
  // anything, so no timer can fire before it answers.
  busy: {
    run: async (_event, step) => {
      try {
        return await step.do(
          "busy",
          { retries: { limit: 0, delay: 0 }, timeout: 1 },
          () => {
            busyFor(5);
            return "answered";
          }
        );
      } catch (error) {
        return { caught: errorOf(error) };
      }
    },
  },
  // Two steps at once: one fails its first attempt and retries a second
  // later, while the other is out at its effect.
  "retry-beside": {
    run: async (event, step) => {
      const { instanceId } = event;
      return await Promise.all([
        step.do(
          "flaky",
          { retries: { limit: 1, delay: "1 second", backoff: "constant" } },
          async (context) => {
            const receipt = await effect(instanceId, "flaky", context);
            if (context.attempt === 1) {
              throw namedError("FlakyError", "attempt 1 failed");
            }
            return receipt;
          }
        ),
        step.do(
          "steady",
          async (context) => await effect(instanceId, "steady", context)
        ),
      ]);
    },
  },
  // Two steps at once that both fail their first attempt: "slow" retries
  // an hour later, and "fast", after a step "lead" that succeeds, a
  // second later.
  "staggered-retries": {
    run: async (event, step) => {
      const { instanceId } = event;
      const failsOnce =
        (label: string) =>
        async (context: WorkflowStepContext): Promise<string> => {
          const receipt = await effect(instanceId, label, context);
          if (context.attempt === 1) {
            throw namedError("FlakyError", "attempt 1 failed");
          }
          return receipt;
        };
      return await Promise.all([
        step.do(
          "slow",
          { retries: { limit: 1, delay: "1 hour", backoff: "constant" } },
          failsOnce("slow")
        ),
        (async (): Promise<string> => {
          await step.do(
            "lead",
            async (context) => await effect(instanceId, "lead", context)
          );
          return await step.do(
            "fast",
            { retries: { limit: 1, delay: "1 second", backoff: "constant" } },
            failsOnce("fast")
          );
        })(),
      ]);
    },
  },
  // Two steps at once, for a host whose handlers have little wall time.
  // Two steps side by side, each with a timeout of half a second.
  // A sleep the params give (in ms), then a step whose timeout takes most
  // of a budgeted handler's second.
  "budget-napper": {
    run: async (event, step) => {
      await step.sleep("nap", durationIn(event.payload, 1000));
      return await step.do(
        "after",
        { timeout: 900 },
        async (context) => await effect(event.instanceId, "after", context)
      );
    },
  },
  // A step, then one whose timeout takes most of a budgeted handler's
  // second: a pause asked for during the first stops before the second.
  "budget-pair": {
    run: async (event, step) => {
      await step.do(
        "first",
        async (context) => await effect(event.instanceId, "first", context)
      );
      return await step.do(
        "second",
        { timeout: 900 },
        async (context) => await effect(event.instanceId, "second", context)
      );
    },
  },
  // One step whose timeout takes most of a budgeted handler's second.
  "near-budget": {
    run: async (event, step) =>
      await step.do(
        "long",
        { timeout: 900 },
        async (context) => await effect(event.instanceId, "long", context)
      ),
  },
  "quick-pair": {
    run: async (event, step) => {
      const { instanceId } = event;
      const quick = { timeout: 500 };
      return await Promise.all([
        step.do(
          "first",
          quick,
          async (context) => await effect(instanceId, "first", context)
        ),
        step.do(
          "second",
          quick,
          async (context) => await effect(instanceId, "second", context)
        ),
      ]);
    },
  },
  pair: {
    run: async (event, step) => {
      const { instanceId } = event;
      return await Promise.all([
        step.do(
          "first",
          async (context) => await effect(instanceId, "first", context)
        ),
        step.do(
          "second",
          async (context) => await effect(instanceId, "second", context)
        ),
      ]);
    },
  },
  // A step configured by the params, after a checkpoint each activation
  // passes, so the test can hold the activation that takes the run over
  // before it reaches the step.
  "taken-over": {
    run: async (event, step) => {
      const { instanceId, payload } = event;
      await checkpoint(instanceId, "activation");
      const config: unknown = paramOf(payload, "config");
      try {
        const result: unknown = await Reflect.apply(step.do, step, [
          "taken",
          config,
          async (context: WorkflowStepContext) =>
            await effect(instanceId, "taken", context),
        ]);
        return result;
      } catch (error) {
        return { caught: errorOf(error) };
      }
    },
  },
  // A step whose callback calls a step of its own, which answers only
  // after the outer attempt timed out; the author catches the timeout and,
  // once the test lets it, makes one more step.
  outlived: {
    run: async (event, step) => {
      const { instanceId } = event;
      let caught: { name: string; message: string } | undefined;
      try {
        await step.do(
          "outer",
          { retries: { limit: 0, delay: 0 }, timeout: "1 second" },
          async () => {
            const inner = await step.do(
              "inner",
              async (context) => await effect(instanceId, "inner", context)
            );
            witness(instanceId, "inner-answered");
            return inner;
          }
        );
      } catch (error) {
        caught = errorOf(error);
      }
      await checkpoint(instanceId, "after");
      const final = await step.do(
        "final",
        async (context) => await effect(instanceId, "final", context)
      );
      return { caught, final };
    },
  },
  // A run whose definition ends while one of its steps is still out.
  stray: {
    run: async (event, step) => {
      // Not awaited on purpose: its answer comes after the run ended.
      const late = async (): Promise<void> => {
        try {
          await step.do(
            "late",
            async (context) => await effect(event.instanceId, "late", context)
          );
        } catch {
          witness(event.instanceId, "late-caught");
        } finally {
          witness(event.instanceId, "late-finally");
        }
      };
      void late();
      // Held by the test until the step's effect is out: the run ends
      // while it is.
      await checkpoint(event.instanceId, "end");
      return "done";
    },
  },
  // A step whose callback calls another step, then a last step.
  nesting: {
    run: async (event, step) => {
      const { instanceId } = event;
      const outer = await step.do(
        "outer",
        async () =>
          await step.do(
            "inner",
            async (context) => await effect(instanceId, "inner", context)
          )
      );
      const last = await step.do(
        "last",
        async (context) => await effect(instanceId, "last", context)
      );
      return { outer, last };
    },
  },
  // A step, a sleep of the duration in the params, another step.
  napper: {
    run: async (event, step) => {
      const before = await step.do(
        "before",
        async (context) => await effect(event.instanceId, "before", context)
      );
      await step.sleep("nap", durationIn(event.payload, "1 hour"));
      const after = await step.do(
        "after",
        async (context) => await effect(event.instanceId, "after", context)
      );
      return { before, after };
    },
  },
  // A sleep until the time in the params.
  "sleeps-until": {
    run: async (event, step) => {
      const at: unknown = paramOf(event.payload, "at");
      // As an author passing whatever they were given would.
      await Reflect.apply(step.sleepUntil, step, ["until", at]);
      return "woke";
    },
  },
  // A step, a wait for an "approved" event, another step.
  approval: {
    run: async (event, step) => {
      await step.do(
        "before",
        async (context) => await effect(event.instanceId, "before", context)
      );
      const approved = await step.waitForEvent("approval", {
        type: "approved",
        timeout: durationIn(event.payload, "1 hour"),
      });
      const after = await step.do(
        "after",
        async (context) => await effect(event.instanceId, "after", context)
      );
      return { approved, after };
    },
  },
  // Two waits for the same event type.
  votes: {
    run: async (event, step) => {
      await step.do(
        "before",
        async (context) => await effect(event.instanceId, "before", context)
      );
      const first = await step.waitForEvent("first", { type: "vote" });
      const second = await step.waitForEvent("second", { type: "vote" });
      return [first.payload, second.payload];
    },
  },
  // A step, then a wait for events matching its params' `match` until its
  // params' `until`; with `twice`, a second wait for the same after it. A
  // timeout is caught, and answered.
  matches: {
    run: async (event, step) => {
      // SAFETY: whatever the test passed, unchecked here: the engine is
      // what checks it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const match = paramOf(event.payload, "match") as EventMatch[];
      // SAFETY: as above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const deadline = paramOf(event.payload, "until") as number;
      await step.do(
        "before",
        async (context) => await effect(event.instanceId, "before", context)
      );
      try {
        const first = await step.waitForMatch("first", {
          match,
          until: deadline,
        });
        if (paramOf(event.payload, "twice") !== true) {
          return [first.payload];
        }
        const second = await step.waitForMatch("second", {
          match,
          until: deadline,
        });
        return [first.payload, second.payload];
      } catch (error) {
        return { timedOut: errorOf(error) };
      }
    },
  },
  // A wait with the timeout in the params; when it runs out, the author
  // catches that and waits again for the same type.
  deadline: {
    run: async (event, step) => {
      try {
        const reply = await step.waitForEvent("reply", {
          type: "reply",
          timeout: durationIn(event.payload, "1 hour"),
        });
        return { reply: reply.payload };
      } catch (error) {
        const later = await step.waitForEvent("later", { type: "reply" });
        return { timedOut: errorOf(error), later: later.payload };
      }
    },
  },
  // A definition whose replay strays from its first activation, on
  // something outside any step: the wait it reaches, its event type, or
  // its timeout; or a wait where it first reached a step that retries.
  drifts: {
    run: async (event, step) => {
      const what = paramOf(event.payload, "what");
      const first = (await checkpoint(event.instanceId, "drift")) === 1;
      if (what === "retry") {
        if (first) {
          return await step.do(
            "flaky",
            { retries: { limit: 1, delay: "1 hour" } },
            () => {
              throw namedError("FlakyError", "attempt failed");
            }
          );
        }
        return await step.waitForEvent("second", { type: "x" });
      }
      if (what === "new-wait") {
        return await step.waitForEvent(first ? "first" : "second", {
          type: "x",
        });
      }
      if (what === "type") {
        return await step.waitForEvent("held", { type: first ? "a" : "b" });
      }
      return await step.waitForEvent("held", {
        type: "x",
        timeout: first ? "1 hour" : "2 hours",
      });
    },
  },
  // A step and a sleep at once, in the order the params say.
  mixes: {
    run: async (event, step) => {
      const work = async (): Promise<string> =>
        await step.do(
          "work",
          async (context) => await effect(event.instanceId, "work", context)
        );
      const nap = async (): Promise<void> => {
        await step.sleep("nap", "1 hour");
      };
      return paramOf(event.payload, "first") === "sleep"
        ? await Promise.all([nap(), work()])
        : await Promise.all([work(), nap()]);
    },
  },
  // A step, and a sleep the definition reaches while that step is still
  // on its way back (the test decides when, by the checkpoint).
  "step-then-sleep": {
    run: async (event, step) => {
      const { instanceId } = event;
      const doing = (async (): Promise<string> => {
        try {
          const receipt = await step.do(
            "work",
            async (context) => await effect(instanceId, "work", context)
          );
          witness(instanceId, "continued");
          return receipt;
        } finally {
          witness(instanceId, "finally");
        }
      })();
      await checkpoint(instanceId, "nap");
      await step.sleep("nap", "1 hour");
      return await doing;
    },
  },
  // Two sleeps awaited together: the first the duration the params say,
  // the second a second longer.
  naps: {
    run: async (event, step) => {
      const first = Number(durationIn(event.payload, 200));
      await Promise.all([
        step.sleep("first", first),
        step.sleep("second", first + 1000),
      ]);
      return "slept";
    },
  },
  // A wait for "go" beside a step the test holds out at its effect.
  listens: {
    run: async (event, step) => {
      const [heard, done] = await Promise.all([
        step.waitForEvent("go", { type: "go", timeout: "1 hour" }),
        step.do(
          "slow",
          async (context) => await effect(event.instanceId, "slow", context)
        ),
      ]);
      return { payload: heard.payload, done };
    },
  },
  // A wait for a match on "go" beside a step the test holds out at its
  // effect.
  "listens-for-match": {
    run: async (event, step) => {
      const [heard, done] = await Promise.all([
        step.waitForMatch("go", {
          match: [{ type: "go", attributes: { subject: "now" } }],
          until: Date.now() + 60 * 60 * 1000,
        }),
        step.do(
          "slow",
          async (context) => await effect(event.instanceId, "slow", context)
        ),
      ]);
      return { payload: heard.payload, done };
    },
  },
  // A step that fails its first attempt and retries soon, beside a
  // longer sleep.
  "retry-nap": {
    run: async (event, step) => {
      const { instanceId } = event;
      return await Promise.all([
        step.do(
          "flaky",
          {
            retries: {
              limit: 1,
              delay: "1 second",
              backoff: "constant",
            },
          },
          async (context) => {
            const receipt = await effect(instanceId, "flaky", context);
            if (context.attempt === 1) {
              throw namedError("FlakyError", "attempt 1 failed");
            }
            return receipt;
          }
        ),
        step.sleep("nap", 2500),
      ]);
    },
  },
  "nested-config": {
    run: async ({ instanceId }, step) =>
      await step.do(
        "outer",
        { retries: { limit: 1, delay: 0 } },
        async (parent) => {
          await step.do(
            "inner",
            { timeout: parent.attempt * 30_000 },
            async (context) => await effect(instanceId, "inner", context)
          );
          throw namedError("FlakyError", "retry the parent");
        }
      ),
  },
  "nested-budget": {
    run: async ({ instanceId }, step) =>
      await step.do("outer", once, async () => {
        await checkpoint(instanceId, "before-inner");
        return await step.do(
          "inner",
          once,
          async (context) => await effect(instanceId, "inner", context)
        );
      }),
  },
  "nested-slots": {
    run: async ({ instanceId }, step) => {
      const parent = step.do("outer", async () => {
        await checkpoint(instanceId, "before-child");
        const child = await step.do(
          "shared",
          async (context) => await effect(instanceId, "child", context)
        );
        await checkpoint(instanceId, "after-child");
        return child;
      });
      await checkpoint(instanceId, "before-first");
      const first = step.do(
        "shared",
        async (context) => await effect(instanceId, "first", context)
      );
      await checkpoint(instanceId, "after-first");
      const child = await parent;
      const last = await step.do(
        "shared",
        async (context) => await effect(instanceId, "last", context)
      );
      return [await first, child, last];
    },
  },
  "nested-timeout": {
    run: async ({ instanceId }, step) =>
      await step.do(
        "outer",
        { timeout: "1 second", retries: { limit: 1, delay: 0 } },
        async (parent) => {
          const child = step.do(
            "inner",
            async (context) => await effect(instanceId, "inner", context)
          );
          if (parent.attempt === 2) {
            await checkpoint(instanceId, "rejoined");
          }
          return await child;
        }
      ),
  },
  "nested-failure": {
    run: async ({ instanceId }, step) => {
      const retryOnce = { retries: { limit: 1, delay: 0 } };
      return await step.do(
        "outer",
        retryOnce,
        async () =>
          await step.do("inner", retryOnce, async (context) => {
            await effect(instanceId, "inner", context);
            throw namedError("ChildError", "child failed");
          })
      );
    },
  },
  "nested-parallel": {
    run: async ({ instanceId }, step) =>
      await step.do(
        "outer",
        { timeout: 800 },
        async () =>
          await step.do(
            "middle",
            { retries: { limit: 1, delay: 0 } },
            async (middle) => {
              const values = await Promise.all(
                ["a", "b"].map(
                  async (label) =>
                    await step.do(
                      "shared",
                      async (context) =>
                        await effect(instanceId, label, context)
                    )
                )
              );
              if (middle.attempt === 1) {
                throw namedError("FlakyError", "retry the middle");
              }
              return values;
            }
          )
      ),
  },
  "nested-clock": {
    run: async (_event, step) =>
      await step.do(
        "outer",
        async () =>
          await step.do(
            "inner",
            { retries: { limit: 1, delay: "1 minute" } },
            (child) => {
              if (child.attempt === 1) {
                throw namedError("FlakyError", "retry the child");
              }
              return child.attempt;
            }
          )
      ),
  },
  "nested-replay": {
    run: async (_event, step) => {
      const first = await step.do(
        "outer",
        { retries: { limit: 1, delay: 0 } },
        async (parent) => {
          const value = await step.do(
            "shared",
            { retries: { limit: 1, delay: 50 } },
            (child) => {
              if (child.attempt === 1) {
                throw namedError("FlakyError", "retry the child");
              }
              return child.step.count;
            }
          );
          if (parent.attempt === 1) {
            throw namedError("FlakyError", "retry the parent");
          }
          return value;
        }
      );
      await step.waitForEvent("resume", { type: "go" });
      return [first, await step.do("shared", (context) => context.step.count)];
    },
  },
  // A step whose callback starts another that fails and schedules a
  // retry an hour away, then returns without it; then two sleeps, each a
  // suspension of its own.
  "nested-retry": {
    run: async (_event, step) => {
      await step.do("outer", async () => {
        // Detached: the outer step's outcome doesn't wait for it.
        void step
          .do("inner", { retries: { limit: 1, delay: "1 hour" } }, () => {
            throw namedError("FlakyError", "attempt 1 failed");
          })
          .catch(() => null);
        await scheduler.wait(100);
        return "outer";
      });
      await step.sleep("first", 200);
      await step.sleep("second", 200);
      return "done";
    },
  },
  // A sleep called from inside a step's callback.
  "sleep-in-step": {
    run: async (_event, step) =>
      await step.do("outer", async () => {
        await step.sleep("inside", 1000);
        return "slept";
      }),
  },
  // The author's own timer, then two sleeps one after the other: a pause
  // sent during the timer finds a replay out before it reached either.
  "timer-naps": {
    run: async (_event, step) => {
      await scheduler.wait(300);
      await step.sleep("first", 100);
      await step.sleep("second", "1 hour");
      return "done";
    },
  },
  // Two sleeps raced, the shorter first to land, then a third: the
  // winner, witnessed on every replay, is what the run returns.
  "sleep-race": {
    run: async (event, step) => {
      const named = async (name: string, ms: number): Promise<string> => {
        await step.sleep(name, ms);
        return name;
      };
      const winner = await Promise.race([
        named("long", 600),
        named("short", 100),
      ]);
      witness(event.instanceId, winner);
      await step.sleep("after", 1200);
      return winner;
    },
  },
  // Two branches awaited together, then a sleep, so the run replays. The
  // first run reaches step "a" at once and "b" lands later, so "a"'s
  // outcome is journaled first; a replay reaches "a" only after a timer
  // of the author's own, with "b" read back at once. With `jitter`, every
  // call comes after a random delay of up to that many ms, as a host's
  // I/O before its step would put it.
  "late-branch": {
    run: async (event, step) => {
      const { instanceId } = event;
      const jitter = Number(paramOf(event.payload, "jitter") ?? 0);
      const first = (await checkpoint(instanceId, "late-branch")) === 1;
      const a = async (): Promise<string> => {
        await lag(first ? 0 : 300);
        await lag(Math.random() * jitter);
        return await step.do("a", async (context) => {
          await effect(instanceId, "a", context);
          return "a";
        });
      };
      const b = async (): Promise<string> => {
        await lag(Math.random() * jitter);
        return await step.do("b", async (context) => {
          await lag(first ? 100 : 0);
          await effect(instanceId, "b", context);
          return "b";
        });
      };
      const both = await Promise.all([a(), b()]);
      await step.sleep("after", 200);
      return both;
    },
  },
  // A sleep parked an hour away beside a branch that reaches its step
  // only after 300 ms of I/O of its own, said busy (`busy`) or not.
  "busy-branch": {
    run: async (event, step) => {
      const { instanceId } = event;
      const busy = paramOf(event.payload, "busy") === true;
      const work = async (): Promise<string> => {
        const done = busy ? step.busy() : undefined;
        await lag(300);
        const made = step.do("work", async (context) => {
          await effect(instanceId, "work", context);
          return "work";
        });
        done?.();
        // Once is enough.
        done?.();
        return await made;
      };
      const [, worked] = await Promise.all([
        step.sleep("nap", "1 hour"),
        work(),
      ]);
      return worked;
    },
  },
  // A wait raced against a sleep, inside the author's own handlers.
  races: {
    run: async (event, step) => {
      try {
        return await Promise.race([
          step.waitForEvent("reply", { type: "reply" }),
          step.sleep("give-up", "1 hour"),
        ]);
      } catch {
        witness(event.instanceId, "caught");
        return "caught";
      } finally {
        witness(event.instanceId, "finally");
      }
    },
  },
  // An author who tries every way there is to hear of a wait that hasn't
  // ended: catch and finally, a transport that turns rejections into
  // values, and a sibling that rejects under Promise.allSettled.
  guarded: {
    run: async (event, step) => {
      const { instanceId } = event;
      const how: unknown = paramOf(event.payload, "how");
      await step.do(
        "before",
        async (context) => await effect(instanceId, "before", context)
      );
      const wait = async (): Promise<unknown> => {
        if (how === "sleep") {
          await step.sleep("held", "1 hour");
          return undefined;
        }
        return await step.waitForEvent("held", { type: "go" });
      };
      if (how === "settled") {
        const outcome = await settled(wait);
        witness(instanceId, outcome.ok ? "settled-ok" : "settled-error");
        return outcome.ok;
      }
      if (how === "children") {
        const results = await Promise.allSettled([
          wait(),
          Promise.reject(namedError("ChildError", "a child failed")),
        ]);
        witness(instanceId, "all-settled");
        return results.map((result) => result.status);
      }
      try {
        await wait();
        witness(instanceId, "returned");
      } catch {
        witness(instanceId, "caught");
      } finally {
        witness(instanceId, "finally");
      }
      return "done";
    },
  },
};

/** How long a test run's compensating replay may take. */
export const testRollbackReplayMs = 200;

/** How long a subscription to a test run may wait for its next event. */
export const testSubscriptionWaitMs = 2000;

/** How long the test host may take to take notifications. */
export const testNotifyTimeoutMs = 300;
/** How many test replays in a row may end without the rollbacks. */
export const testRollbackReplays = 3;

/** A run with an ID that starts with this is counted while it starts. */
export const countedPrefix = "counted-";
const countedStartMs = 20;
/** How many counted starts are out now, and the most ever at once. */
export const startsOut = { now: 0, most: 0 };

/** A run with an ID that starts with this is heard after each commit. */
export const heardPrefix = "heard-";

/** A run with an ID that starts with this has a host that fails as it hears each commit. */
export const failingHearPrefix = "failing-hear-";

/** A run with an ID that starts with this fails to be created. */
export const unstartablePrefix = "unstartable-";
/** A run with an ID that starts with this fails to be deleted. */
export const undeletablePrefix = "undeletable-";

/**
 * One step that reads its attempt's lease (`attemptLease`) as it starts,
 * after the checkpoint "lease" the test may hold it at, and once the step
 * has returned; it times out after the params' `duration`, with no retry.
 */
const leased = (
  leaseOf: (key: string, attempt: number) => AttemptLease | undefined
): WorkflowDefinition => ({
  run: async (event, step) => {
    const id = event.instanceId;
    let attempt: WorkflowStepContext | undefined;
    const read = (at: string, context: WorkflowStepContext): void => {
      readLease(id, {
        at,
        lease: leaseOf(context.idempotencyKey, context.attempt),
      });
    };
    await step.do(
      "lease",
      {
        timeout: durationIn(event.payload, "10 minutes"),
        retries: { limit: 0, delay: 0 },
      },
      async (context) => {
        attempt = context;
        await checkpoint(id, "before lease");
        read("started", context);
        await checkpoint(id, "lease");
        read("after the checkpoint", context);
        return "done";
      }
    );
    if (attempt !== undefined) {
      read("returned", attempt);
    }
    return "done";
  },
});

export class TestRuns extends WorkflowRun {
  protected override readonly maxStreamOutputBytes = testMaxStreamBytes;
  protected override readonly maxRunStreamBytes = testMaxRunStreamBytes;
  /** Short, so a replay held outside any step is tried again soon. */
  protected override readonly rollbackReplayMs = testRollbackReplayMs;
  /** Few, so replays that never get the rollbacks back end soon. */
  protected override readonly rollbackReplays = testRollbackReplays;

  protected definition({
    definition,
  }: DefinitionIdentity): WorkflowDefinition | undefined {
    if (definition === "leased") {
      return leased((key, attempt) => this.attemptLease(key, attempt));
    }
    if (definition === "redeployed") {
      return redeployed();
    }
    return definitions[definition] ?? resultDefinitions[definition];
  }

  // oxlint-disable-next-line class-methods-use-this -- the test's clock, shared by every run
  protected override clock(): number {
    return measuredClock();
  }

  /** Short, so a subscription that waits too long is closed soon. */
  protected override readonly subscriptionWaitMs: number =
    testSubscriptionWaitMs;

  /** Short, so a host that never answers is given up on soon. */
  protected override readonly notifyTimeoutMs: number = testNotifyTimeoutMs;

  /**
   * The host: takes the run's notifications into `hostNotifications`, with
   * the activation fence as it took them into `hostFences`, held at the
   * checkpoint "notify" if the test holds it, failing as many times as
   * `notifyFailures` says, or not answering once if `notifyHangs` says.
   */
  protected override async notify(
    notifications: readonly RunNotification[]
  ): Promise<void> {
    const id = notifications[0]?.instanceId ?? "";
    await checkpoint(id, "notify");
    const failures = notifyFailures.get(id) ?? 0;
    if (failures > 0) {
      notifyFailures.set(id, failures - 1);
      throw new Error("the host is down");
    }
    if (notifyHangs.delete(id)) {
      await Promise.withResolvers<never>().promise;
    }
    hostNotifications.push(...notifications);
    hostFences.push({
      run: id,
      statuses: notifications.map(({ status }) => status),
      over: this.generationOver(),
    });
  }

  /**
   * The host: hears each turn's committed writes of a run whose ID asks
   * it to into `hostCommits`, and fails as it hears them for one whose ID
   * asks that too.
   */
  protected override committed(): void {
    const id = this.instanceId() ?? "";
    const fails = id.startsWith(failingHearPrefix);
    if (!fails && !id.startsWith(heardPrefix)) {
      return;
    }
    const journal = this.journal();
    if (journal !== undefined) {
      heardCommit({
        run: journal.run.instance_id,
        status: journal.run.status,
        events: journal.events.length,
      });
    }
    if (fails) {
      throw new Error("the host failed as it heard the commit");
    }
  }

  override async alarm(): Promise<void> {
    try {
      await super.alarm();
    } finally {
      handled.push(this.ctx.id.toString());
      handledAt.push({ object: this.ctx.id.toString(), order: tick() });
    }
  }

  /** Fails, as storage might, for an instance ID that asks it to. */
  override async start(command: StartCommand): Promise<StartOutcome> {
    if (command.instanceId.startsWith(unstartablePrefix)) {
      throw new Error("storage failed as the run was created");
    }
    if (!command.instanceId.startsWith(countedPrefix)) {
      return await super.start(command);
    }
    // Held a moment, so starts a batch has out at once overlap.
    startsOut.now += 1;
    startsOut.most = Math.max(startsOut.most, startsOut.now);
    try {
      await scheduler.wait(countedStartMs);
      return await super.start(command);
    } finally {
      startsOut.now -= 1;
    }
  }

  /** The tests' way to `advanceClock`, which only a host's test calls. */
  /** Every test run here is the tests' own. */
  // oxlint-disable-next-line class-methods-use-this -- the seam it overrides
  protected override testsRun(): boolean {
    return true;
  }

  async advanceClockBy(ms: number): Promise<void> {
    await this.advanceClock(ms);
  }

  /** The tests' way to `passWait`, which only a host's test calls. */
  async passWaitNow(): Promise<void> {
    await this.passWait();
  }

  /** The tests' way to `restartActivation`, which only a host's test calls. */
  async restartNow(): Promise<void> {
    await this.restartActivation();
  }

  /** Fails, as storage might, for a run whose ID asks it to. */
  override async deleteRun(): Promise<DeleteOutcome> {
    const run = this.journal()?.run;
    if (run?.instance_id.startsWith(undeletablePrefix) === true) {
      throw new Error("storage failed as the run was deleted");
    }
    return await super.deleteRun();
  }
}

/**
 * Run objects whose alarm handlers give attempts a second of wall time:
 * an activation's first attempt still runs, and any later one with the
 * default timeout is left for a fresh activation.
 */
/** The wall time BudgetedRuns give attempts. */
export const budgetedHandlerMs = 1000;

export class BudgetedRuns extends TestRuns {
  protected override readonly handlerBudgetMs = budgetedHandlerMs;
  /** Long enough for a delivery to take most of a handler's wall time. */
  protected override readonly notifyTimeoutMs = budgetedHandlerMs * 2;
}

/** How long ShortTombstoneRuns keep a tombstone. */
export const shortTombstoneMs = 1000;

/** Run objects whose tombstones expire after a second, not 30 days. */
export class ShortTombstoneRuns extends TestRuns {
  protected override readonly tombstoneMs = shortTombstoneMs;
}

/** Run objects whose host let a subscription wait no time at all. */
export class MiswaitedRuns extends TestRuns {
  protected override readonly subscriptionWaitMs: number = 0;
}

/** Run objects whose host gave its notifications no time at all. */
export class MistimedRuns extends TestRuns {
  protected override readonly notifyTimeoutMs = 0;
}

// The run object of a host that misconfigured it, bound as MISCONFIGURED.
export { MisconfiguredRuns } from "./misconfigured.ts";

// A clock with daily tasks only, bound as DAILY_CLOCK.
export { DailyClock } from "./daily-clock.ts";

export default {
  fetch: (): Response => new Response(null, { status: 404 }),
};
