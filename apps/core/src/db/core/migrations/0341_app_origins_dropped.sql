-- Where each App created from a blueprint came from, which only the
-- blueprint update flow read, removed with it. Its trigger
-- (`app_origins_removed_app_insert`, 0170) goes with the table.
DROP TABLE `app_origins`;
