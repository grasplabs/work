// Cloudflare Turnstile, loaded only where someone signs up, and rendered
// explicitly into the form's own box (developers.cloudflare.com/turnstile/
// get-started/client-side-rendering). Its token is single-use: the form
// resets the widget after every try.

export const turnstileScript =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileOptions {
  sitekey: string;
  action: string;
  language: string;
  theme: "auto";
  size: "flexible";
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
}

export interface Turnstile {
  render: (container: HTMLElement, options: TurnstileOptions) => string;
  reset: (widget: string) => void;
  remove: (widget: string) => void;
}

const isTurnstile = (value: unknown): value is Turnstile =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "render") === "function";

let loading: Promise<Turnstile> | undefined;

const load = async (): Promise<Turnstile> => {
  const { promise, resolve, reject } = Promise.withResolvers<Turnstile>();
  const script = document.createElement("script");
  script.src = turnstileScript;
  script.async = true;
  script.addEventListener("load", () => {
    const turnstile: unknown = Reflect.get(window, "turnstile");
    if (isTurnstile(turnstile)) {
      resolve(turnstile);
    } else {
      reject(new Error("Turnstile unavailable"));
    }
  });
  script.addEventListener("error", () => {
    script.remove();
    reject(new Error("Turnstile unavailable"));
  });
  document.head.append(script);
  return await promise;
};

/** Turnstile's API, its script added to the page once; asked again after a failure, it tries again. */
export const loadTurnstile = async (): Promise<Turnstile> => {
  loading ??= load();
  try {
    return await loading;
  } catch (error) {
    loading = undefined;
    throw error;
  }
};
