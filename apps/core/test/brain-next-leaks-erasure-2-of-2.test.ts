import { brainNextLeaksErasureFile } from "./brain-next-leaks-erasure-tests.ts";

// The part of brain-next-leaks-erasure-tests.ts's tests this file's name says: the run
// is split over 2 files so no one file takes as long as a shard
// (parted-tests.ts), and file-parts.test.ts checks that they run every
// test once.
brainNextLeaksErasureFile(import.meta.url);
