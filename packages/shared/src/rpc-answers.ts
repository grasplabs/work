import { log } from "./log.ts";

// The rule: a method called over RPC never returns another call's answer
// with that call's disposer still on it. Every RPC answer that is an
// object carries one (Cloudflare's RPC lifecycle: "When an RPC returns any
// kind of object, that object will have a disposer added by the system");
// returned on with it, it holds the method's call open until its caller
// lets go of the answer, and the caller's own invocation with it, which a
// caller that never disposes (core's clock) never does: every alarm then
// stayed open until its object restarted, so it never slept and took a
// deploy's code only once the deferral ran out (staging, December 2026:
// through the gateway, and through a Workspace handing on its chat's
// answer). Calling the disposer without taking it off holds it as well.
// So a method that answers with another call's answer hands it on through
// `releasedAnswer`; core's calls between its own objects (`callObject`)
// hand every answer back that way.

/**
 * The answer of an RPC call as data: the call it came from released, and
 * the disposer the runtime put on it (its own `Symbol.dispose`) taken off.
 * What is left is the answer's data, not copied. Anything else is handed
 * on as it is: a primitive, a `Response` (its body is read through, and
 * its call ends once it has been), and an object whose only disposer is
 * its class's or a prototype's (a live handle of the caller's own, never
 * the runtime's on an answer).
 *
 * Releasing never fails the call: the call it answers has already acted
 * (a mail sent, a connection's action run, a quota set), so a throw here
 * would have its caller try the act again. A disposer that throws is
 * logged and left; one that can't be taken off leaves a copy of the data
 * (`structuredClone`, which drops symbol keys) handed on in its place, and
 * an answer that can't even be copied goes on as it is, logged.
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
  try {
    const dispose: unknown = Reflect.get(answer, Symbol.dispose);
    if (typeof dispose === "function") {
      Reflect.apply(dispose, answer, []);
    }
  } catch {
    log.warn("rpc.answer_release_failed", {});
  }
  try {
    if (Reflect.deleteProperty(answer, Symbol.dispose)) {
      return answer;
    }
    return structuredClone(answer);
  } catch {
    log.warn("rpc.answer_unreleased", {});
    return answer;
  }
};
