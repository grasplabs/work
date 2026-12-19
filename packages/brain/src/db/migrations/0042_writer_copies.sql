-- Seek the writer's earlier copies before resolving any reader's aliases.
-- A free relation keeps the statement digest and separator across aliases.
CREATE INDEX memories_writer_copy_idx ON memories (
  writer_subject, attribute,
  CASE WHEN one_value=0 AND object IS NULL THEN value_key
       WHEN attribute IS NULL THEN substr(value_key,1,65) END
) WHERE writer_subject IS NOT NULL AND retired_at IS NULL;
