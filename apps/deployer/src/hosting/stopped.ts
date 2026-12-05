/**
 * What an offboarded client's scripts run instead of its release
 * (src/hosting/offboarding.ts): nothing. One module, the same for core and
 * connect, exporting every Durable Object class the script has, each with
 * an alarm that does nothing, and answering every request, its objects'
 * included, with a plain refusal. It binds nothing, so it reaches no
 * database, bucket, object, mail or other Worker, and acts or costs
 * nothing.
 *
 * The classes stay, under their names, so their objects and what they
 * store stay too: Cloudflare refuses a version that drops a class its
 * objects depend on (10064), and changing a class's code needs no
 * migration. An alarm still set fires once into the empty handler and is
 * gone, as nothing sets it again. Uploaded with an immediate code update,
 * so a busy object stops now rather than finishing on the release's code,
 * and its WebSockets close; one it kept through hibernation closes at its
 * next message. Taking the client back provisions its release again over
 * it (src/hosting/offboarding.ts), which finds everything as it was. All
 * of this was tried on Cloudflare in December 2026, inside a dispatch
 * namespace too, with throwaway scripts. An
 * invocation that was running already (a tab's open connection to core)
 * goes on with the version it began on until it ends, which no upload
 * changes; the objects it calls answer it as stopped.
 */
import type { WorkerUpload } from "../cloudflare/workers.ts";

/** What every request to a stopped client is answered, its people's browsers included. */
export const stoppedWords = "This organization's Grasp is stopped.";

/**
 * A Durable Object class's name: an identifier that starts with a capital,
 * so it never meets the module's own names, and nothing else goes into it.
 */
const className = /^[A-Z][A-Za-z0-9_]*$/u;

/** The module's name in the upload. */
const mainModule = "stopped.js";

/**
 * The stopped module's source, exporting `classes`. A WebSocket an object
 * kept through hibernation is closed at its next message.
 */
export const stoppedModule = (classes: readonly string[]): string => {
  const odd = classes.find((name) => !className.test(name));
  if (odd !== undefined) {
    throw new TypeError(`${odd} isn't a class name`);
  }
  const words = JSON.stringify(stoppedWords);
  return [
    "const refusal = () =>",
    `  new Response(${words}, {`,
    "    status: 503,",
    '    headers: { "content-type": "text/plain; charset=utf-8" },',
    "  });",
    ...classes.map(
      (name) =>
        `export class ${name} { fetch() { return refusal(); } alarm() {} webSocketMessage(socket) { socket.close(1001, ${words}); } }`
    ),
    "export default { fetch: refusal };",
    "",
  ].join("\n");
};

/**
 * The stopped version of a script with the Durable Object classes
 * `classes`, as the Workers API takes it: no bindings, no migration, no
 * static files, live at once.
 */
export const stoppedUpload = (classes: readonly string[]): WorkerUpload => {
  const source = new TextEncoder().encode(stoppedModule(classes));
  return {
    releaseId: "stopped",
    metadata: {
      main_module: mainModule,
      compatibility_date: "2026-11-01",
      bindings: [],
      code_update_strategy: { mode: "immediate" },
    },
    modules: [
      {
        name: mainModule,
        type: "application/javascript+module",
        size: source.byteLength,
        stream: async () => await Promise.resolve(new Blob([source]).stream()),
      },
    ],
  };
};
