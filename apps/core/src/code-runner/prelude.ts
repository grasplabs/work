/**
 * The first code each run's interpreter evaluates, before the model's
 * module (runner.ts): a function of the run's one way out, `host`, which
 * it keeps in its closure and never puts on `globalThis`, so the model's
 * code can only reach it through what this builds on it: `console`, the
 * run's `env` and how its module is loaded and called. It takes what it
 * uses of the language first, so code that replaces a global or a
 * prototype afterwards changes none of it.
 *
 * It only ever hands `host` strings and numbers it made itself, and only
 * formats: the runner bounds everything it is handed (how many lines,
 * how much text), whatever this sends. As pi's code mode's prelude
 * (`@earendil-works/pi-codemode`), whose shape this follows: the host
 * answers a call by settling it by its number (`settle`), and its result
 * crosses as JSON text.
 */
export const preludeSource = `(function (host, room, exportNeeded, names, maxTimers) {
  "use strict";
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const toText = String;
  const slice = Function.prototype.call.bind(String.prototype.slice);
  const join = Function.prototype.call.bind(Array.prototype.join);
  const map = Function.prototype.call.bind(Array.prototype.map);
  const has = Reflect.has;
  const get = Reflect.get;
  const freeze = Object.freeze;
  const create = Object.create;
  const define = Object.defineProperty;
  const ProxyOf = Proxy;
  const ErrorOf = Error;
  const MapOf = Map;
  const mapGet = Function.prototype.call.bind(Map.prototype.get);
  const mapSet = Function.prototype.call.bind(Map.prototype.set);
  const mapDelete = Function.prototype.call.bind(Map.prototype.delete);
  const PromiseOf = Promise;
  const then = Function.prototype.call.bind(Promise.prototype.then);
  const resolve = Promise.resolve.bind(Promise);
  const tooLarge = {};
  const tooLargeText = "(a value too large to show, over " + room + " characters)";

  // A value as text, never throwing, whatever the value does: serializing
  // stops as soon as it would pass room, instead of building all of a
  // huge value first. \`tooLarge\` for one past room.
  const render = (value) => {
    if (typeof value === "string") {
      return value;
    }
    let size = 0;
    try {
      const json = stringify(value, (key, item) => {
        size += key.length + (typeof item === "string" ? item.length : 8);
        if (size > room) {
          throw tooLarge;
        }
        return item;
      });
      return json === undefined ? toText(value) : json;
    } catch (error) {
      if (error === tooLarge) {
        return tooLarge;
      }
      try {
        return toText(value);
      } catch {
        return "(a value that can't be shown)";
      }
    }
  };

  // What the run sent that was cut or replaced, for the outcome to say.
  const cut = () => {
    host("cut");
  };

  // Never longer than room: \`large\` for a value too large to show.
  const shown = (value, large) => {
    try {
      const text = render(value);
      if (text === tooLarge) {
        cut();
        return large;
      }
      const whole = toText(text);
      if (whole.length > room) {
        cut();
        return slice(whole, 0, room);
      }
      return whole;
    } catch {
      return "(a value that can't be shown)";
    }
  };

  // What the code returned, as JSON, a string too, so core reads back the
  // value it was; a string whose JSON passes room, cut until it fits: each
  // round keeps the share of it that room is of its JSON, always less, so
  // it ends. A value too large to show is none.
  const returned = (value) => {
    if (typeof value !== "string") {
      return shown(value, undefined);
    }
    let part = value;
    let json = stringify(part);
    while (json.length > room) {
      cut();
      part = slice(part, 0, (part.length * room) / json.length);
      json = stringify(part);
    }
    return json;
  };

  // What the code threw, as text: \`Name: message\` and its stack where it
  // has one, as V8 writes it, never throwing (a thrown Proxy's traps may
  // throw anything).
  const describe = (error) => {
    try {
      if (typeof error === "object" && error !== null && error instanceof ErrorOf) {
        const name = toText(get(error, "name"));
        const message = toText(get(error, "message"));
        const stack = get(error, "stack");
        const head = message === "" ? name : name + ": " + message;
        return shown(typeof stack === "string" && stack !== "" ? head + "\\n" + stack : head, tooLargeText);
      }
      return shown(error, tooLargeText);
    } catch {
      return "(an error that can't be described)";
    }
  };

  const write = (...parts) => {
    let line = "";
    for (let index = 0; index < parts.length; index += 1) {
      const part = shown(parts[index], tooLargeText);
      line = index === 0 ? part : line + " " + part;
      if (line.length > room) {
        cut();
        break;
      }
    }
    host("out", slice(line, 0, room));
  };
  const console = create(null);
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    define(console, level, { value: write, enumerable: true });
  }
  define(globalThis, "console", { value: freeze(console), writable: true, configurable: true });

  // The run's calls waiting on the host, by their number.
  const waiting = new MapOf();
  let next = 0;
  const call = (api, method, args) =>
    new PromiseOf((settled, failed) => {
      // Trailing \`undefined\`s are an optional argument left out, as JSON
      // can't say \`undefined\`.
      let end = args.length;
      while (end > 0 && args[end - 1] === undefined) {
        end -= 1;
      }
      const sent = [];
      for (let index = 0; index < end; index += 1) {
        sent[index] = args[index];
      }
      let json;
      try {
        json = stringify(sent);
      } catch (error) {
        failed(new TypeError("env." + api + "." + method + " was passed a value that can't be sent: " + describe(error)));
        return;
      }
      next += 1;
      mapSet(waiting, next, { settled, failed });
      host("call", next, api, method, json);
    });

  // Timers, kept by their number, run by the host once their time comes:
  // a callback that throws ends nothing but itself, as in a browser.
  const timers = new MapOf();
  let nextTimer = 0;
  const setTimeout = (callback, delay, ...args) => {
    if (typeof callback !== "function") {
      throw new TypeError("setTimeout takes a function.");
    }
    nextTimer += 1;
    const id = nextTimer;
    if (host("timer", id, +delay || 0) !== true) {
      throw new RangeError("A run may have at most " + maxTimers + " timers waiting at once.");
    }
    mapSet(timers, id, () => callback(...args));
    return id;
  };
  const clearTimeout = (id) => {
    if (mapDelete(timers, id)) {
      host("cancel", id);
    }
  };
  define(globalThis, "setTimeout", { value: setTimeout, writable: true, configurable: true });
  define(globalThis, "clearTimeout", { value: clearTimeout, writable: true, configurable: true });

  const given = join(map(names, (name) => "env." + name), ", ");
  const apis = create(null);
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const api = new ProxyOf(create(null), {
      get(target, method) {
        if (typeof method !== "string" || method === "then") {
          return undefined;
        }
        return (...args) => call(name, method, args);
      },
    });
    define(apis, name, { value: api, enumerable: true });
  }
  const env = new ProxyOf(apis, {
    get(target, name) {
      if (typeof name === "string" && name !== "then" && !has(target, name)) {
        throw new ErrorOf(
          "This chat has no API named env." + name + ". It has: " + (names.length === 0 ? "none" : given) + "."
        );
      }
      return get(target, name);
    },
  });
  // The run's own context: the run ends once its function's promise
  // settles, so nothing waits on what it is handed.
  const ctx = freeze({ waitUntil: () => undefined });

  const finish = (kind, text) => {
    host("done", kind, text);
  };

  return freeze({
    // The host's answer to call \`id\`: its value as JSON text (none for
    // \`undefined\`), or the error it threw, by its name and message, with
    // its code and details as JSON.
    settle(id, ok, payload, name, extras) {
      const found = mapGet(waiting, id);
      if (found === undefined) {
        return;
      }
      mapDelete(waiting, id);
      if (ok) {
        found.settled(payload === undefined ? undefined : parse(payload));
      } else {
        const error = new ErrorOf(payload);
        if (typeof name === "string" && name !== "" && name !== "Error") {
          define(error, "name", { value: name, writable: true, configurable: true });
        }
        if (typeof extras === "string") {
          const { code, details } = parse(extras);
          if (code !== undefined) {
            define(error, "code", { value: code, writable: true, enumerable: true, configurable: true });
          }
          if (details !== undefined) {
            define(error, "details", { value: details, writable: true, enumerable: true, configurable: true });
          }
        }
        found.failed(error);
      }
    },
    // Timer \`id\`'s time came.
    fire(id) {
      const callback = mapGet(timers, id);
      if (callback === undefined) {
        return;
      }
      mapDelete(timers, id);
      try {
        callback();
      } catch {
        // Its own failure: nothing waits on a timer's callback.
      }
    },
    // The model's module as it loads, then its default export called with
    // \`(null, env, ctx)\`: \`loaded\` once it is there to call, then
    // \`returned\` or \`threw\`; \`load\` for a module that didn't load or
    // export a function.
    start(module) {
      then(
        module,
        (namespace) => {
          const code = get(namespace, "default");
          if (typeof code !== "function") {
            finish("load", exportNeeded);
            return;
          }
          host("loaded");
          then(
            then(resolve(), () => code(null, env, ctx)),
            (value) => {
              finish("returned", value === undefined ? undefined : returned(value));
            },
            (error) => {
              finish("threw", describe(error));
            }
          );
        },
        (error) => {
          finish("load", describe(error));
        }
      );
    },
    describe,
  });
})`;
