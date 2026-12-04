/**
 * The Secrets Store secrets of the admin's and the deployer's Workers
 * (each one's wrangler.jsonc): read by name, a missing or empty one
 * refused by name.
 */

/** A Secrets Store secret's binding, as either Worker's env holds it. */
interface StoredSecret {
  get: () => Promise<string>;
}

/** The names of `E`'s Secrets Store bindings. */
export type StoreSecretOf<E> = {
  [Name in keyof E]-?: E[Name] extends StoredSecret ? Name : never;
}[keyof E] &
  string;

/** A Secrets Store secret the admin or the deployer needs isn't there. */
export class MissingStoreSecretError extends Error {
  /** The secret that isn't there: its name, never a value. */
  readonly secret: string;

  constructor(name: string) {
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

/** Whether `binding` is a Secrets Store secret's. */
const isStoredSecret = (binding: unknown): binding is StoredSecret =>
  typeof binding === "object" &&
  binding !== null &&
  "get" in binding &&
  typeof binding.get === "function";

/**
 * The value of `env`'s Secrets Store secret `name`. One that's missing or
 * empty stops the caller (`MissingStoreSecretError`), naming the secret
 * and nothing of its value: Deploy platform copies every one of them in
 * from 1Password, so a gap is a store to fix, not a secret to leave off.
 */
export const storeSecret = async <E extends object>(
  env: E,
  name: StoreSecretOf<E>
): Promise<string> => {
  const binding: unknown = Reflect.get(env, name);
  let value = "";
  try {
    value = isStoredSecret(binding) ? await binding.get() : "";
  } catch {
    // The binding throws for a secret the store doesn't have: reported
    // below, by name.
  }
  if (value === "") {
    throw new MissingStoreSecretError(name);
  }
  return value;
};
