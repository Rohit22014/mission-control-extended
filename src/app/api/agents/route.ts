import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { queryAll, queryOne, run } from '@/lib/db';
import { getOpenClawClient } from '@/lib/openclaw/client';
import type { Agent, CreateAgentRequest } from '@/lib/types';

// GET /api/agents - List all agents
export async function GET(request: NextRequest) {
  try {
    const workspaceId = request.nextUrl.searchParams.get('workspace_id');

    let agents: Agent[];
    if (workspaceId) {
      agents = queryAll<Agent>(`
        SELECT * FROM agents WHERE workspace_id = ? ORDER BY is_master DESC, name ASC
      `, [workspaceId]);
    } else {
      agents = queryAll<Agent>(`
        SELECT * FROM agents ORDER BY is_master DESC, name ASC
      `);
    }
    return NextResponse.json(agents);
  } catch (error) {
    console.error('Failed to fetch agents:', error);
    return NextResponse.json({ error: 'Failed to fetch agents' }, { status: 500 });
  }
}

// POST /api/agents - Create a new agent
export async function POST(request: NextRequest) {
  try {
    const body: CreateAgentRequest & { workspace_id?: string } = await request.json();

    if (!body.name || !body.role) {
      return NextResponse.json({ error: 'Name and role are required' }, { status: 400 });
    }

    const id = uuidv4();
    const now = new Date().toISOString();

    run(
      `INSERT INTO agents (id, name, role, description, avatar_emoji, is_master, workspace_id, soul_md, user_md, agents_md, llm_provider, llm_model, telegram_bot_token, telegram_chat_id, discord_webhook_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        body.name,
        body.role,
        body.description || null,
        body.avatar_emoji || '🤖',
        body.is_master ? 1 : 0,
        body.workspace_id || 'default',
        body.soul_md || null,
        body.user_md || null,
        body.agents_md || null,
        body.llm_provider || null,
        body.llm_model || null,
        body.telegram_bot_token || null,
        body.telegram_chat_id || null,
        (body as { discord_webhook_url?: string }).discord_webhook_url || null,
        now,
        now,
      ]
    );

    // Sync with OpenClaw: create agent and push persona files
    let openclawAgentId: string | null = null;
    try {
      const client = getOpenClawClient();
      if (client.isConnected()) {
        const agentSlug = body.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        const workspacePath = `~/.openclaw/agents/${agentSlug}/workspace`;

        // Create agent in OpenClaw
        const result = await client.call<{ agentId?: string; id?: string }>('agents.create', {
          name: agentSlug,
          workspace: workspacePath,
          ...(body.llm_provider && body.llm_model
            ? { model: `${body.llm_provider}/${body.llm_model}` }
            : {}),
        });
        openclawAgentId = result?.agentId || result?.id || agentSlug;

        // Push persona files if provided
        if (body.soul_md) {
          await client.call('agents.files.set', {
            agentId: openclawAgentId,
            name: 'SOUL.md',
            content: body.soul_md,
          });
        }
        if (body.user_md) {
          await client.call('agents.files.set', {
            agentId: openclawAgentId,
            name: 'USER.md',
            content: body.user_md,
          });
        }
        if (body.agents_md) {
          await client.call('agents.files.set', {
            agentId: openclawAgentId,
            name: 'AGENTS.md',
            content: body.agents_md,
          });
        }

        // Configure Telegram if bot token provided
        if (body.telegram_bot_token) {
          const accountId = `tg-${agentSlug}`;
          try {
            await client.call('config.patch', {
              patch: {
                channels: {
                  telegram: {
                    accounts: {
                      [accountId]: {
                        token: body.telegram_bot_token,
                      },
                    },
                  },
                },
                bindings: [{
                  agentId: openclawAgentId,
                  match: { channel: 'telegram', accountId },
                }],
              },
            });
            await client.call('config.apply', {});
          } catch (telegramErr) {
            console.warn('[Agents] Failed to configure Telegram in OpenClaw:', telegramErr);
          }
        }

        // Save openclaw_agent_id in DB
        run('UPDATE agents SET openclaw_agent_id = ? WHERE id = ?', [openclawAgentId, id]);
        console.log(`[Agents] Created OpenClaw agent: ${openclawAgentId}`);
      }
    } catch (openclawErr) {
      // Non-fatal: agent is created in DB even if OpenClaw sync fails
      console.warn('[Agents] Failed to sync agent with OpenClaw:', openclawErr);
    }

    // Log event
    run(
      `INSERT INTO events (id, type, agent_id, message, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [uuidv4(), 'agent_joined', id, `${body.name} joined the team`, now]
    );

    const agent = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);
    return NextResponse.json(agent, { status: 201 });
  } catch (error) {
    console.error('Failed to create agent:', error);
    return NextResponse.json({ error: 'Failed to create agent' }, { status: 500 });
  }
}
