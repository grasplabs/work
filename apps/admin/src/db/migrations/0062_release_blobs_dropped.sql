-- Every release keeps its bundle, so nothing reads or writes which blobs
-- each release names any more. `releases.bundle_deleted_at` stays: it
-- marks the releases whose bundles were deleted before.
DROP TABLE `release_blobs`;
