import { forwardsMethod, gatewayScriptOf } from "@grasp-os/shared/gateway";
import { WorkerEntrypoint } from "cloudflare:workers";

// The gateway (@grasp-os/shared/gateway, GRA-1217): every
// method a placed core calls on its `CONNECT` binding, `fetch` included,
// is its own connect's, called on the one script the binding's props name
// (the deployer sets them as it uploads core), whatever the caller passes.
// The gateway has no method of its own and takes no script from anyone.

/** The constant answer to a binding the gateway won't serve: it names nothing. */
const unavailable = (): Error => new Error("connect unavailable");

/** How a dispatch namespace's stub answers for a script it hasn't got. */
const workerNotFound = "Worker not found";

interface GatewayEnv {
  CLIENTS: DispatchNamespace;
}

/**
 * The client's connect, as the binding's props name it, or a constant
 * refusal: no props, a script that isn't a client connect's, or one the
 * namespace hasn't got. Cloudflare's own "Worker not found" names the
 * script, so it never reaches the caller.
 */
const connectOf = (env: GatewayEnv, props: unknown): Fetcher => {
  const script = gatewayScriptOf(props);
  if (script === undefined) {
    throw unavailable();
  }
  try {
    return env.CLIENTS.get(script);
  } catch {
    throw unavailable();
  }
};

/**
 * Connect's answer as the gateway hands it on: its data, the call it came
 * from released and its disposer taken off (Cloudflare's RPC lifecycle:
 * "When an RPC returns any kind of object, that object will have a
 * disposer added by the system"; "if any stubs are passed, then the
 * execution context is implicitly extended until all such stubs are
 * disposed"). Handed on with its disposer, an answer kept the gateway's
 * call open until core let go of it, which core never does: for core's
 * clock, every alarm stayed open until its object restarted, so it never
 * slept and took a deploy's code only when the deferral ran out (staging,
 * December 2026, and a throwaway pair on Cloudflare). Connect answers with
 * data alone, so what is left holds nothing of the call, and goes on
 * uncopied: a package's or a file's bytes, up to 16 MiB, exist once in the
 * gateway, which every client shares. A response (`fetch`, and connect's
 * methods that answer one) goes on as it is: its body is read through the
 * gateway, and its call ends once it has been. A primitive has no disposer.
 */
const handedOn = (answer: unknown): unknown => {
  if (
    typeof answer !== "object" ||
    answer === null ||
    answer instanceof Response
  ) {
    return answer;
  }
  const dispose: unknown = Reflect.get(answer, Symbol.dispose);
  if (typeof dispose === "function") {
    Reflect.apply(dispose, answer, []);
    Reflect.deleteProperty(answer, Symbol.dispose);
  }
  return answer;
};

/**
 * What the gateway answers for the method `key`: a call of that method on
 * the client's connect, its answer handed on as data (`handedOn`), or
 * nothing for a name it never forwards.
 */
export const forwarded = (
  env: GatewayEnv,
  props: unknown,
  key: string | symbol
): ((...args: unknown[]) => Promise<unknown>) | undefined => {
  if (!forwardsMethod(key)) {
    return undefined;
  }
  return async (...args) => {
    const connect: unknown = connectOf(env, props);
    const method: unknown =
      typeof connect === "object" && connect !== null
        ? Reflect.get(connect, key)
        : undefined;
    if (typeof method !== "function") {
      throw unavailable();
    }
    try {
      const answer: unknown = await Reflect.apply(method, connect, args);
      return handedOn(answer);
    } catch (error) {
      // The namespace's own refusal names the script: never passed on.
      // Anything connect throws crosses as it would on a direct binding.
      if (error instanceof Error && error.message.startsWith(workerNotFound)) {
        throw unavailable();
      }
      throw error;
    }
  };
};

export default class Gateway extends WorkerEntrypoint<GatewayEnv> {
  constructor(ctx: ExecutionContext, env: GatewayEnv) {
    super(ctx, env);
    const props: unknown = Reflect.get(ctx, "props");
    // Every method read is answered by `forwarded`: the instance's own
    // members stay its own only as the runtime needs them.
    // The runtime calls each method on the instance it constructs, so the
    // proxy is that instance: no method is ever read from the class.
    // oxlint-disable-next-line no-constructor-return -- see above
    return new Proxy(this, {
      get: (target, key, receiver) =>
        forwardsMethod(key)
          ? forwarded(env, props, key)
          : Reflect.get(target, key, receiver),
    });
  }

  // Declared for the upload, which wants a handler; the proxy answers it
  // with connect's own `fetch`.
  // oxlint-disable-next-line class-methods-use-this -- never called: see above
  override fetch(): Response {
    return new Response(null, { status: 500 });
  }
}
