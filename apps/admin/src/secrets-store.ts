/**
 * The admin's Secrets Store secrets (wrangler.jsonc): read by name, a
 * missing or empty one refused by name. The deploy pipeline and the
 * admin's own pages both read their secrets here.
 */
import "@tanstack/react-start/server-only";

/** The admin's Secrets Store bindings (wrangler.jsonc). */
export type StoreSecret = {
  [Name in keyof Env]-?: Env[Name] extends SecretsStoreSecret ? Name : never;
}[keyof Env];

/** A Secrets Store secret the admin needs isn't there. */
export class MissingStoreSecretError extends Error {
  /** The secret that isn't there: its name, never a value. */
  readonly secret: StoreSecret;

  constructor(name: StoreSecret) {
    super(`${name} is missing from Secrets Store`);
    this.name = "MissingStoreSecretError";
    this.secret = name;
  }
}

/** What `read` answers, or null when a secret it reads isn't in Secrets Store. */
export const ifStored = async <T>(
  read: () => Promise<T>
): Promise<T | null> => {
  try {
    return await read();
  } catch (error) {
    if (error instanceof MissingStoreSecretError) {
      return null;
    }
    throw error;
  }
};

/**
 * The value of the Secrets Store secret `name`. One that's missing or
 * empty stops the caller (`MissingStoreSecretError`), naming the secret
 * and nothing of its value: Deploy platform copies every one of them in
 * from 1Password, so a gap is a store to fix, not a secret to leave off.
 */
export const storeSecret = async (
  env: Env,
  name: StoreSecret
): Promise<string> => {
  let value = "";
  try {
    value = await env[name].get();
  } catch {
    // The binding throws for a secret the store doesn't have: reported
    // below, by name.
  }
  if (value === "") {
    throw new MissingStoreSecretError(name);
  }
  return value;
};
