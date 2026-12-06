/**
 * The answer of an RPC call as data: the call it came from released, and
 * the disposer the runtime put on it taken off (Cloudflare's RPC
 * lifecycle: "When an RPC returns any kind of object, that object will
 * have a disposer added by the system"; "if any stubs are passed, then the
 * execution context is implicitly extended until all such stubs are
 * disposed"). An answer returned on from an RPC method with that disposer
 * still on it holds the method's call open until its caller lets go of
 * it, and the caller's own with it; calling the disposer without taking
 * it off holds it as well. Core's clock never lets go: every alarm then
 * stayed open until its object restarted, so it never slept and took a
 * deploy's code only once the deferral ran out (staging, December 2026:
 * through the gateway, and through a Workspace handing on its chat's
 * answer). What is left is the answer's data, not copied. A response goes
 * on as it is: its body is read through, and its call ends once it has
 * been. A primitive has no disposer.
 *
 * Only for a call answered with data: a stub or a stream in the answer
 * goes with the call.
 */
export const releasedAnswer = <T>(answer: T): T => {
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
