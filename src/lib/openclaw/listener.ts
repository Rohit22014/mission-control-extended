/**
 * OpenClaw Event Listener
 *
 * Listens for chat events from OpenClaw and handles task completion detection.
 * When an agent replies with TASK_COMPLETE, this listener:
 * 1. Updates the task status to 'review'
 * 2. Sets the agent back to 'standby'
 * 3. Logs the completion event
 * 4. Broadcasts SSE update to UI
 * 5. Sends Telegram notification if configured
 */

import { v4 as uuidv4 } from 'uuid';
import { queryOne, queryAll, run } from '@/lib/db';
import { broadcast } from '@/lib/events';
import { sendAgentDiscordNotification, sendLiveFeedDiscord } from '@/lib/discord';
import { getOpenClawClient } from './client';
import type { Agent, Task, OpenClawSession } from '@/lib/types';

let initialized = false;

interface ChatContentBlock {
  type: string;
  text?: string;
}

interface ChatEventPayload {
  sessionKey?: string;
  session?: string;
  content?: string | ChatContentBlock[];
  message?: string | { role?: string; content?: string | ChatContentBlock[]; text?: string };
  text?: string;
  role?: string;
  state?: string;
}

/**
 * Initialize the OpenClaw event listener.
 * Safe to call multiple times - only attaches once.
 */
export function initOpenClawListener(): void {
  if (initialized) return;

  const client = getOpenClawClient();

  client.on('chat', (payload: ChatEventPayload) => {
    handleChatEvent(payload).catch(err => {
      console.error('[Listener] Error handling chat event:', err);
    });
  });

  initialized = true;
  console.log('[Listener] OpenClaw event listener initialized');
}

function extractContent(payload: ChatEventPayload): { content: string; role: string } {
  // Handle nested message format: { message: { role, content: [{type, text}] } }
  const msg = payload.message;
  if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
    const role = msg.role || '';
    const msgContent = msg.content;
    if (Array.isArray(msgContent)) {
      return { content: msgContent.map(b => b.text || '').join('\n'), role };
    }
    if (typeof msgContent === 'string') return { content: msgContent, role };
    if (typeof msg.text === 'string') return { content: msg.text, role };
  }
  // Handle flat format
  if (Array.isArray(payload.content)) {
    return { content: payload.content.map(b => b.text || '').join('\n'), role: payload.role || '' };
  }
  if (typeof payload.content === 'string') return { content: payload.content, role: payload.role || '' };
  if (typeof payload.message === 'string') return { content: payload.message, role: payload.role || '' };
  if (typeof payload.text === 'string') return { content: payload.text, role: payload.role || '' };
  return { content: '', role: payload.role || '' };
}

async function handleChatEvent(payload: ChatEventPayload): Promise<void> {
  // Only process final messages
  if (payload.state && payload.state !== 'final') return;

  const { content, role } = extractContent(payload);
  if (role && role !== 'assistant') return;
  if (!content || typeof content !== 'string') return;

  const taskCompleteMatch = content.match(/TASK_COMPLETE:\s*([\s\S]*)/);
  if (!taskCompleteMatch) return;

  const summary = taskCompleteMatch[1].trim();
  const sessionKey = payload.sessionKey || payload.session || '';
  console.log(`[Listener] Task completion detected. Session: ${sessionKey}, Summary: ${summary}`);

  // Find the openclaw session record by matching the session key
  // sessionKey format: agent:{openclaw_agent_id}:{openclaw_session_id}
  let session: OpenClawSession | undefined;

  if (sessionKey) {
    // Try matching by openclaw_session_id (the last segment of the key)
    const parts = sessionKey.split(':');
    const openclawSessionId = parts.length >= 3 ? parts.slice(2).join(':') : parts[parts.length - 1];

    session = queryOne<OpenClawSession>(
      'SELECT * FROM openclaw_sessions WHERE openclaw_session_id = ? AND status = ?',
      [openclawSessionId, 'active']
    );

    // Fallback: try matching full key
    if (!session) {
      session = queryOne<OpenClawSession>(
        'SELECT * FROM openclaw_sessions WHERE openclaw_session_id = ? AND status = ?',
        [sessionKey, 'active']
      );
    }
  }

  // If no session key match, try to find any active session with a task
  if (!session) {
    const sessions = queryAll<OpenClawSession>(
      'SELECT * FROM openclaw_sessions WHERE status = ? AND task_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1',
      ['active']
    );
    if (sessions.length > 0) {
      session = sessions[0];
    }
  }

  if (!session || !session.task_id) {
    console.warn('[Listener] Could not find matching session/task for completion event');
    return;
  }

  const task = queryOne<Task>('SELECT * FROM tasks WHERE id = ?', [session.task_id]);
  const agent = queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [session.agent_id]);

  if (!task) {
    console.warn(`[Listener] Task ${session.task_id} not found`);
    return;
  }

  const now = new Date().toISOString();

  // 1. Update task status to review
  run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', ['review', now, task.id]);

  // 2. Log completion activity
  run(
    `INSERT INTO task_activities (id, task_id, agent_id, activity_type, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [uuidv4(), task.id, session.agent_id, 'completed', summary, now]
  );

  // 3. Log completion event
  run(
    `INSERT INTO events (id, type, agent_id, task_id, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [uuidv4(), 'task_completed', session.agent_id, task.id,
      `${agent?.name || 'Agent'} completed "${task.title}": ${summary}`, now]
  );

  // 4. Set agent to standby
  if (agent) {
    run('UPDATE agents SET status = ?, updated_at = ? WHERE id = ?', ['standby', now, agent.id]);
  }

  // 5. Update session
  run('UPDATE openclaw_sessions SET task_id = NULL, updated_at = ? WHERE id = ?', [now, session.id]);

  // 6. Broadcast SSE updates
  const updatedTask = queryOne<Task>('SELECT * FROM tasks WHERE id = ?', [task.id]);
  if (updatedTask) {
    broadcast({ type: 'task_updated', payload: updatedTask });
  }
  broadcast({
    type: 'agent_completed',
    payload: {
      taskId: task.id,
      sessionId: session.openclaw_session_id,
      agentName: agent?.name,
      summary,
    },
  });

  // 7. Send Telegram notification
  if (agent) {
    const chatId = agent.telegram_chat_id || process.env.DEFAULT_TELEGRAM_CHAT_ID;
    if (chatId) {
      try {
        const client = getOpenClawClient();
        if (client.isConnected()) {
          const message = `Task Complete: ${task.title}\n\nAgent: ${agent.name}\nSummary: ${summary}`;

          await client.call('send', {
            channel: 'telegram',
            to: chatId,
            message,
            accountId: 'default',
            idempotencyKey: `task-complete-${task.id}-${Date.now()}`,
          });
          console.log(`[Listener] Telegram notification sent to ${chatId}`);
        }
      } catch (telegramErr) {
        console.warn('[Listener] Failed to send Telegram notification:', telegramErr);
      }
    }
  }

  // 8. Send Discord notifications
  if (agent) {
    // Per-agent Discord webhook
    if (agent.discord_webhook_url) {
      try {
        await sendAgentDiscordNotification(
          agent.discord_webhook_url,
          agent.name,
          agent.avatar_emoji || '🤖',
          task.title,
          summary
        );
        console.log(`[Listener] Discord agent notification sent for ${agent.name}`);
      } catch (discordErr) {
        console.warn('[Listener] Failed to send agent Discord notification:', discordErr);
      }
    }

    // Global live feed Discord webhook
    sendLiveFeedDiscord('task_completed', `${agent.name} completed "${task.title}": ${summary}`, {
      agentName: agent.name,
      agentEmoji: agent.avatar_emoji,
      taskTitle: task.title,
      taskId: task.id,
    });
  }

  console.log(`[Listener] Task "${task.title}" moved to review. Agent ${agent?.name || 'unknown'} set to standby.`);
}
