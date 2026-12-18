import journal from './meta/_journal.json';
import m0000 from './0000_draft_store.sql';
import m0001 from './0001_checkpoint_kinds_and_chats.sql';
import m0002 from './0002_gate_builds.sql';
import m0003 from './0003_base_read_again.sql';
import m0004 from './0004_chats_dropped.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004
    }
  }
  