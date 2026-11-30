import journal from './meta/_journal.json';
import m0000 from './0000_chat_tables.sql';
import m0001 from './0001_chat_work.sql';
import m0002 from './0002_message_agent_dropped.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002
    }
  }
  