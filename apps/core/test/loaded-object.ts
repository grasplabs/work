/**
 * The object of a Durable Object's class, as `runInDurableObject` hands
 * the object the runtime holds: each of core's classes loads its code as
 * its first object is made (src/platform/lazy-object.ts), and the runtime's object
 * calls the one the loaded class made. Its state is that one's.
 */
export const objectIn = (instance: object): object => {
  const object: unknown = Reflect.get(instance, "object");
  if (typeof object !== "object" || object === null) {
    throw new TypeError("The object's class has not loaded");
  }
  return object;
};
