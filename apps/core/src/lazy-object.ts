/**
 * A Durable Object class that loads its code when its first object is
 * made, not when core starts: what each class of core's exports (index.ts).
 *
 * Why: an object woken in a new isolate first evaluates every module core
 * imports as it starts. Imported from index.ts directly, that was all of
 * core: every class, the Worker's routes, sign-in, chat apps. Loaded here,
 * a woken object evaluates its own class's chunks alone (apps/core/
 * bundle.ts splits at each `import()`). On Cloudflare that took the median
 * wake of an object in a new isolate from 766 to 545 ms for an App's, 771
 * to 667 for a preview's and 853 to 718 for a store's (December 2026). The
 * rest is the isolate's and the JavaScript core uploads, which a new
 * isolate takes whether it runs it or not: about 510 ms with none of it
 * evaluated, against 180 ms for a Worker of no code.
 *
 * How: the first object of a class in an isolate loads the class inside
 * `blockConcurrencyWhile`, before which the runtime delivers it no event:
 * no call, alarm, request or socket message reaches it before its class
 * is loaded and its object made, with whatever that object's own
 * constructor blocks for. Every later object of the class in the isolate
 * is made at once. A call is looked up as it is delivered, so the class's
 * methods, put on the shell's prototype as its first object is made, are
 * found as the class's own were; the handlers the runtime reads off an
 * object as it is made (`handlers`) are on it from the start. A class that
 * fails to load fails each call to its object with its error, as a
 * constructor that throws does: the runtime resets the object, and the
 * next call loads it again.
 */
import { DurableObject } from "cloudflare:workers";

/** A Durable Object class of core's, as its binding makes its objects. */
type ObjectClass = new (ctx: DurableObjectState, env: Env) => object;

/**
 * What the runtime calls an object's handlers by: it reads them off the
 * object once it is made, before its class is loaded, so they are on every
 * one. One its class doesn't have fails as a call of a method it doesn't
 * have; none is called on an object without it.
 */
const handlers = [
  "fetch",
  "alarm",
  "webSocketMessage",
  "webSocketClose",
  "webSocketError",
] as const;

/** The method `key` of `object`, called with `args`. */
const callOn = (object: object, key: PropertyKey, args: unknown[]): unknown => {
  const method: unknown = Reflect.get(object, key);
  if (typeof method !== "function") {
    throw new TypeError(`The object has no method ${String(key)}`);
  }
  return Reflect.apply(method, object, args);
};

/** What of a shell a method of its calls (`forwarder`). */
interface Shell {
  readonly object: object | undefined;
  readonly made: () => Promise<object>;
}

/** The method `key` of the object `shell` makes, called once it is made. */
const callOnceMade = async (
  shell: Shell,
  key: PropertyKey,
  args: unknown[]
): Promise<unknown> => callOn(await shell.made(), key, args);

/**
 * A method that calls the method `key` of the object the shell made: at
 * once, or once it is made. The runtime delivers no event before then
 * (see the header); the tests' runtime, which makes an object inside an
 * event and lets another event in meanwhile, may.
 */
const forwarder = (key: PropertyKey): PropertyDescriptor => ({
  configurable: true,
  writable: true,
  value(this: Shell, ...args: unknown[]): unknown {
    const { object } = this;
    return object === undefined
      ? callOnceMade(this, key, args)
      : callOn(object, key, args);
  },
});

/**
 * Every method of `prototype` and the prototypes it extends, up to the
 * Durable Object base, on `shell` as a `forwarder`, but those `shell` has
 * already (the handlers).
 */
const forwardMethods = (shell: object, prototype: object): void => {
  for (
    let at: object | null = prototype;
    at !== null && at !== DurableObject.prototype && at !== Object.prototype;
    at = Reflect.getPrototypeOf(at)
  ) {
    for (const key of Reflect.ownKeys(at)) {
      const value: unknown = Reflect.getOwnPropertyDescriptor(at, key)?.value;
      if (
        key !== "constructor" &&
        typeof value === "function" &&
        !Object.hasOwn(shell, key)
      ) {
        Object.defineProperty(shell, key, forwarder(key));
      }
    }
  }
};

/**
 * The class `name` of the module `load` imports, loaded as the first
 * object of it in an isolate is made. Extended by the class index.ts
 * exports under that name, which its binding and migrations name.
 */
export const lazyObject = <
  M extends Record<K, ObjectClass>,
  K extends keyof M & string,
>(
  load: () => Promise<M>,
  name: K
): M[K] => {
  /** The class, once this isolate loaded it. */
  let loaded: ObjectClass | undefined;

  class LazyObject extends DurableObject<Env> implements Shell {
    /**
     * The object of the loaded class, which every method here calls: an
     * instance's field, which no call over RPC reaches.
     */
    object: object | undefined;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      // The runtime's env, as it hands it to the shell: the loaded class
      // makes the object's own of it (`objectEnv`), as it did when the
      // runtime made its objects.
      if (loaded !== undefined) {
        this.object = new loaded(ctx, this.env);
        return;
      }
      // Loaded and made inside the block, so what the loaded class's own
      // constructor blocks for is part of it: made outside it, its block
      // would wait for this one, which waits for it.
      void ctx.blockConcurrencyWhile(async () => {
        const module = await load();
        const Loaded = module[name];
        if (loaded === undefined) {
          const prototype: unknown = Loaded.prototype;
          if (typeof prototype === "object" && prototype !== null) {
            forwardMethods(LazyObject.prototype, prototype);
          }
          loaded = Loaded;
        }
        this.object = new Loaded(ctx, this.env);
      });
    }

    /**
     * The object once made: after the block that makes it, which a test's
     * runtime may let an event past (`forwarder`). An instance's field, as
     * `object` is.
     */
    readonly made = async (): Promise<object> => {
      await this.ctx.blockConcurrencyWhile(async () => {
        // Nothing: it ends once the block before it did.
      });
      if (this.object === undefined) {
        throw new TypeError("The object could not be made");
      }
      return this.object;
    };
  }

  for (const key of handlers) {
    Object.defineProperty(LazyObject.prototype, key, forwarder(key));
  }
  const shell: ObjectClass = LazyObject;
  // SAFETY: a LazyObject's object answers every method of the loaded
  // class's, from its first event on (see the header): its types are what
  // its callers and its binding see.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return shell as M[K];
};
