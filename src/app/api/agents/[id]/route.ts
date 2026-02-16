import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { queryOne, run } from '@/lib/db';
import { getOpenClawClient } from '@/lib/openclaw/client';
import { sendLiveFeedDiscord } from '@/lib/discord';
import type { Agent, UpdateAgentRequest } from '@/lib/types';

// GET /api/agents/[id] - Get a single agent
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const agent = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);

    if (!agent) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
    }

    return NextResponse.json(agent);
  } catch (error) {
    console.error('Failed to fetch agent:', error);
    return NextResponse.json({ error: 'Failed to fetch agent' }, { status: 500 });
  }
}

// PATCH /api/agents/[id] - Update an agent
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: UpdateAgentRequest & { telegram_bot_token?: string; telegram_chat_id?: string; discord_webhook_url?: string } = await request.json();

    const existing = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);
    if (!existing) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
    }

    const updates: string[] = [];
    const values: unknown[] = [];

    if (body.name !== undefined) {
      updates.push('name = ?');
      values.push(body.name);
    }
    if (body.role !== undefined) {
      updates.push('role = ?');
      values.push(body.role);
    }
    if (body.description !== undefined) {
      updates.push('description = ?');
      values.push(body.description);
    }
    if (body.avatar_emoji !== undefined) {
      updates.push('avatar_emoji = ?');
      values.push(body.avatar_emoji);
    }
    if (body.status !== undefined) {
      updates.push('status = ?');
      values.push(body.status);

      // Log status change event
      const now = new Date().toISOString();
      const statusMessage = `${existing.name} is now ${body.status}`;
      run(
        `INSERT INTO events (id, type, agent_id, message, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), 'agent_status_changed', id, statusMessage, now]
      );

      // Discord live feed
      sendLiveFeedDiscord('agent_status_changed', statusMessage, {
        agentName: existing.name,
        agentEmoji: existing.avatar_emoji,
      });
    }
    if (body.is_master !== undefined) {
      updates.push('is_master = ?');
      values.push(body.is_master ? 1 : 0);
    }
    if (body.soul_md !== undefined) {
      updates.push('soul_md = ?');
      values.push(body.soul_md);
    }
    if (body.user_md !== undefined) {
      updates.push('user_md = ?');
      values.push(body.user_md);
    }
    if (body.agents_md !== undefined) {
      updates.push('agents_md = ?');
      values.push(body.agents_md);
    }
    if (body.llm_provider !== undefined) {
      updates.push('llm_provider = ?');
      values.push(body.llm_provider);
    }
    if (body.llm_model !== undefined) {
      updates.push('llm_model = ?');
      values.push(body.llm_model);
    }
    if (body.telegram_bot_token !== undefined) {
      updates.push('telegram_bot_token = ?');
      values.push(body.telegram_bot_token);
    }
    if (body.telegram_chat_id !== undefined) {
      updates.push('telegram_chat_id = ?');
      values.push(body.telegram_chat_id);
    }
    if (body.discord_webhook_url !== undefined) {
      updates.push('discord_webhook_url = ?');
      values.push(body.discord_webhook_url);
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: 'No updates provided' }, { status: 400 });
    }

    updates.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(id);

    run(`UPDATE agents SET ${updates.join(', ')} WHERE id = ?`, values);

    // Sync changes with OpenClaw if agent has an openclaw_agent_id
    if (existing.openclaw_agent_id) {
      try {
        const client = getOpenClawClient();
        if (client.isConnected()) {
          const agentId = existing.openclaw_agent_id;

          // Push updated persona files
          if (body.soul_md !== undefined) {
            await client.call('agents.files.set', {
              agentId,
              name: 'SOUL.md',
              content: body.soul_md || '',
            });
          }
          if (body.user_md !== undefined) {
            await client.call('agents.files.set', {
              agentId,
              name: 'USER.md',
              content: body.user_md || '',
            });
          }
          if (body.agents_md !== undefined) {
            await client.call('agents.files.set', {
              agentId,
              name: 'AGENTS.md',
              content: body.agents_md || '',
            });
          }

          if (body.llm_provider !== undefined || body.llm_model !== undefined) {
            const provider = body.llm_provider !== undefined ? body.llm_provider : existing.llm_provider;
            const model = body.llm_model !== undefined ? body.llm_model : existing.llm_model;
            if (provider && model) {
              await client.call('agents.update', {
                agentId,
                model: `${provider}/${model}`,
              });
            }
          }

          console.log(`[Agents] Synced updates to OpenClaw agent: ${agentId}`);
        }
      } catch (openclawErr) {
        console.warn('[Agents] Failed to sync agent updates with OpenClaw:', openclawErr);
      }
    }

    const agent = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);
    return NextResponse.json(agent);
  } catch (error) {
    console.error('Failed to update agent:', error);
    return NextResponse.json({ error: 'Failed to update agent' }, { status: 500 });
  }
}

// DELETE /api/agents/[id] - Delete an agent
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const existing = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);

    if (!existing) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
    }

    // Delete or nullify related records first (foreign key constraints)
    run('DELETE FROM openclaw_sessions WHERE agent_id = ?', [id]);
    run('DELETE FROM events WHERE agent_id = ?', [id]);
    run('DELETE FROM messages WHERE sender_agent_id = ?', [id]);
    run('DELETE FROM conversation_participants WHERE agent_id = ?', [id]);
    run('UPDATE tasks SET assigned_agent_id = NULL WHERE assigned_agent_id = ?', [id]);
    run('UPDATE tasks SET created_by_agent_id = NULL WHERE created_by_agent_id = ?', [id]);
    run('UPDATE task_activities SET agent_id = NULL WHERE agent_id = ?', [id]);

    // Now delete the agent
    run('DELETE FROM agents WHERE id = ?', [id]);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete agent:', error);
    return NextResponse.json({ error: 'Failed to delete agent' }, { status: 500 });
  }
}
