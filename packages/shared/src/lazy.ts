/**
 * `make`'s value, made the first time it's asked for and kept: for work a
 * module would otherwise do as it's imported (a table built from `Intl`,
 * an `Intl` object, whose first of a kind loads its locale data, a zod
 * schema derived from another, one turned into JSON Schema). An
 * isolate runs every module of core's bundle before it answers its first
 * request, so that work counts against core's startup, which every request
 * and socket that meets a new isolate waits for. A `make` that throws is
 * made again when asked again, and throws as it did.
 */
export const lazy = <T>(make: () => T): (() => T) => {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
};
