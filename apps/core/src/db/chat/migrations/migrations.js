import journal from './meta/_journal.json';
import m0000 from './0000_chat_tables.sql';
import m0001 from './0001_chat_work.sql';
import m0002 from './0002_unused_dropped.sql';
import m0003 from './0003_transcript_from_the_log.sql';
import m0004 from './0004_pending_write.sql';
import m0005 from './0005_chat_binding.sql';
import m0006 from './0006_emoji_reactions.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004,
m0005,
m0006
    }
  }
  