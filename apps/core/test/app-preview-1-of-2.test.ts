import { appPreviewFile } from "./app-preview-tests.ts";

// The part of app-preview-tests.ts's tests this file's name says: the run
// is split over 2 files so no one file takes as long as a shard
// (parted-tests.ts), and file-parts.test.ts checks that they run every
// test once.
appPreviewFile(import.meta.url);
