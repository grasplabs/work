import { filesPrefix } from "./files.ts";

// How the Brain lays out its objects in the host's bucket, as far as the
// host may know it: whose store an object is part of, and whether it is a
// file the Brain read. Nothing here reaches the Brain; core counts its
// storage by it (org-storage.ts).

/** Where in the host's bucket people's own stores keep their objects. */
export const peoplePrefix = "people/";

/**
 * Whether `key`, an object of the host's bucket, is a file of a version
 * (`filesPrefix`) of any store, the shared one's or a person's own: what
 * the Brain read, rather than its vectors or anything else it keeps.
 */
export const isSourceObject = (key: string): boolean => {
  const own = key.startsWith(peoplePrefix)
    ? key.slice(key.indexOf("/", peoplePrefix.length) + 1)
    : key;
  return own.startsWith(filesPrefix);
};
