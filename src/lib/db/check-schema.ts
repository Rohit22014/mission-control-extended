import { closeDb, getDb, getMigrationStatus, queryOne } from './index';

function fail(message: string): never {
  throw new Error(`[DB Check] ${message}`);
}

function main(): void {
  const db = getDb();

  const migrationStatus = getMigrationStatus(db);
  if (migrationStatus.pending.length > 0) {
    fail(`Pending migrations found: ${migrationStatus.pending.join(', ')}`);
  }

  const requiredTables = [
    'agents',
    'tasks',
    'openclaw_sessions',
    'scheduled_tasks',
    'scheduled_task_runs',
    '_settings',
  ];

  for (const table of requiredTables) {
    const exists = queryOne<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [table]
    );
    if (!exists) {
      fail(`Missing table: ${table}`);
    }
  }

  const agentColumns = db
    .prepare("PRAGMA table_info(agents)")
    .all() as { name: string }[];
  const agentColumnNames = new Set(agentColumns.map((c) => c.name));
  const requiredAgentColumns = [
    'status',
    'openclaw_agent_id',
    'llm_provider',
    'llm_model',
    'telegram_bot_token',
    'telegram_chat_id',
    'discord_webhook_url',
  ];

  for (const column of requiredAgentColumns) {
    if (!agentColumnNames.has(column)) {
      fail(`Missing agents column: ${column}`);
    }
  }

  const idleCount = queryOne<{ count: number }>(
    "SELECT COUNT(*) as count FROM agents WHERE status = 'idle'"
  )?.count || 0;
  if (idleCount > 0) {
    fail(`Found ${idleCount} agent row(s) using deprecated status 'idle'`);
  }

  console.log('[DB Check] Schema and migrations are consistent');
  closeDb();
}

main();

