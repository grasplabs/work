// The rule: a method called over RPC never returns another call's answer
// with that call's disposer still on it. Cloudflare's Workers RPC
// lifecycle (https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/)
// documents that every non-primitive result carries a disposer and that
// the callee's context stays open until it is disposed; it does not say
// what happens when a method returns such a result on from another RPC
// call, and then the method's own call, and its caller's invocation, stay
// open until the caller lets go of it, which core's clock never does
// (staging, December 2026: through the gateway, and through a Workspace
// handing on its chat's answer). Calling the disposer without taking it
// off holds it as well. So a method that answers with another call's
// answer hands it on through `releasedAnswer`; core's calls between its
// own objects (`callObject`) hand every answer back that way.

/**
 * The answer of an RPC call as data: the call it came from released, and
 * the disposer the runtime put on it (its own `Symbol.dispose`) taken off.
 * What is left is the answer's data, not copied. Anything else is handed
 * on as it is: a primitive, a `Response` (its body is read through, and
 * its call ends once it has been), and an object whose only disposer is
 * its class's or a prototype's (a live handle of the caller's own, never
 * the runtime's on an answer).
 *
 * Only for a call answered with data: a stub or a stream in the answer
 * goes with the call.
 */
export const releasedAnswer = <T>(answer: T): T => {
  if (
    typeof answer !== "object" ||
    answer === null ||
    answer instanceof Response ||
    !Object.hasOwn(answer, Symbol.dispose)
  ) {
    return answer;
  }
  const dispose: unknown = Reflect.get(answer, Symbol.dispose);
  if (typeof dispose === "function") {
    Reflect.apply(dispose, answer, []);
  }
  Reflect.deleteProperty(answer, Symbol.dispose);
  return answer;
};
