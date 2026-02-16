/**
 * Scheduler Engine
 *
 * MC-managed scheduler for recurring tasks.
 * Stores next_run_at in DB, uses atomic claims to prevent double-firing.
 * Called periodically via POST /api/scheduler/tick.
 */

import { v4 as uuidv4 } from 'uuid';
import { queryAll, queryOne, run } from '@/lib/db';
import { broadcast } from '@/lib/events';
import { sendLiveFeedDiscord } from '@/lib/discord';
import { getMissionControlUrl } from '@/lib/config';
import { checkUsageIfDue } from '@/lib/usage-checker';
import type { ScheduledTask, ScheduleType, Agent } from '@/lib/types';

/**
 * Compute the next run time for a schedule.
 */
export function computeNextRun(
  scheduleType: ScheduleType,
  scheduleHour: number,
  scheduleMinute: number,
  cronExpression?: string,
  fromDate?: Date
): string {
  const from = fromDate || new Date();

  switch (scheduleType) {
    case 'hourly': {
      const next = new Date(from);
      next.setMinutes(0, 0, 0);
      next.setHours(next.getHours() + 1);
      return next.toISOString();
    }

    case 'daily': {
      const next = new Date(from);
      next.setHours(scheduleHour, scheduleMinute, 0, 0);
      if (next <= from) {
        next.setDate(next.getDate() + 1);
      }
      return next.toISOString();
    }

    case 'weekly_monday': {
      const next = new Date(from);
      next.setHours(scheduleHour, scheduleMinute, 0, 0);
      // Find next Monday (1 = Monday)
      const daysUntilMonday = (8 - next.getDay()) % 7 || 7;
      if (next.getDay() === 1 && next > from) {
        // It's Monday and the time hasn't passed
      } else {
        next.setDate(next.getDate() + daysUntilMonday);
      }
      return next.toISOString();
    }

    case 'weekdays': {
      const next = new Date(from);
      next.setHours(scheduleHour, scheduleMinute, 0, 0);
      if (next <= from) {
        next.setDate(next.getDate() + 1);
      }
      // Skip weekends
      while (next.getDay() === 0 || next.getDay() === 6) {
        next.setDate(next.getDate() + 1);
      }
      return next.toISOString();
    }

    case 'monthly': {
      const next = new Date(from);
      next.setDate(1);
      next.setHours(scheduleHour, scheduleMinute, 0, 0);
      if (next <= from) {
        next.setMonth(next.getMonth() + 1);
      }
      return next.toISOString();
    }

    case 'custom': {
      if (!cronExpression) {
        throw new Error('cron_expression required for custom schedule');
      }
      // Dynamic import would be ideal but we need sync for simplicity
      // Use cron-parser to compute next occurrence
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { parseExpression } = require('cron-parser');
      const interval = parseExpression(cronExpression, { currentDate: from });
      const next = interval.next();
      return next.toDate().toISOString();
    }

    default:
      throw new Error(`Unknown schedule type: ${scheduleType}`);
  }
}

/**
 * Get a human-readable description of a schedule.
 */
export function describeSchedule(
  scheduleType: ScheduleType,
  scheduleHour: number,
  scheduleMinute: number,
  cronExpression?: string
): string {
  const timeStr = `${scheduleHour.toString().padStart(2, '0')}:${scheduleMinute.toString().padStart(2, '0')}`;

  switch (scheduleType) {
    case 'hourly':
      return 'Every hour';
    case 'daily':
      return `Every day at ${timeStr}`;
    case 'weekly_monday':
      return `Every Monday at ${timeStr}`;
    case 'weekdays':
      return `Weekdays at ${timeStr}`;
    case 'monthly':
      return `1st of every month at ${timeStr}`;
    case 'custom':
      return `Custom: ${cronExpression || 'N/A'}`;
    default:
      return 'Unknown schedule';
  }
}

interface TickResult {
  fired: number;
  errors: string[];
}

/**
 * Core scheduler tick. Checks for due schedules, creates tasks, dispatches them.
 * Uses atomic DB claims to prevent double-firing.
 */
export async function tickScheduler(): Promise<TickResult> {
  const now = new Date().toISOString();
  const result: TickResult = { fired: 0, errors: [] };

  // Find all due schedules
  const dueSchedules = queryAll<ScheduledTask>(
    `SELECT st.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
     FROM scheduled_tasks st
     LEFT JOIN agents a ON st.assigned_agent_id = a.id
     WHERE st.enabled = 1 AND st.next_run_at <= ?`,
    [now]
  );

  if (dueSchedules.length === 0) return result;

  const missionControlUrl = getMissionControlUrl();

  for (const schedule of dueSchedules) {
    try {
      // Compute next run BEFORE claiming (so we can set it atomically)
      const nextRun = computeNextRun(
        schedule.schedule_type,
        schedule.schedule_hour,
        schedule.schedule_minute,
        schedule.cron_expression || undefined
      );

      // Atomic claim: only succeeds if next_run_at hasn't changed
      const claimResult = run(
        `UPDATE scheduled_tasks
         SET next_run_at = ?, last_run_at = ?, run_count = run_count + 1, updated_at = ?
         WHERE id = ? AND next_run_at <= ? AND enabled = 1`,
        [nextRun, now, now, schedule.id, now]
      );

      if (claimResult.changes === 0) {
        // Another tick already claimed this one
        continue;
      }

      // Create a new task
      const taskId = uuidv4();
      const taskTitle = schedule.title;

      run(
        `INSERT INTO tasks (id, title, description, status, priority, assigned_agent_id, workspace_id, business_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          taskId,
          taskTitle,
          schedule.description || null,
          'assigned',
          schedule.priority || 'normal',
          schedule.assigned_agent_id,
          schedule.workspace_id,
          'default',
          now,
          now,
        ]
      );

      // Log task creation event
      const agent = queryOne<Agent>('SELECT name FROM agents WHERE id = ?', [schedule.assigned_agent_id]);
      const agentName = agent?.name || 'Unknown';
      const eventMessage = `Scheduled task fired: "${taskTitle}" → ${agentName}`;

      run(
        `INSERT INTO events (id, type, agent_id, task_id, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [uuidv4(), 'task_created', schedule.assigned_agent_id, taskId, eventMessage, now]
      );

      // Record run
      const runId = uuidv4();
      run(
        `INSERT INTO scheduled_task_runs (id, scheduled_task_id, task_id, status, fired_at)
         VALUES (?, ?, ?, ?, ?)`,
        [runId, schedule.id, taskId, 'success', now]
      );

      // Broadcast SSE events
      const createdTask = queryOne(
        `SELECT t.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
         FROM tasks t LEFT JOIN agents a ON t.assigned_agent_id = a.id
         WHERE t.id = ?`,
        [taskId]
      );
      if (createdTask) {
        broadcast({ type: 'task_created', payload: createdTask });
      }
      broadcast({
        type: 'scheduled_task_fired',
        payload: { id: schedule.id, task_id: taskId, fired_at: now },
      });

      // Discord notification
      sendLiveFeedDiscord('scheduled_task_fired', eventMessage, {
        agentName,
        agentEmoji: schedule.assigned_agent_emoji || undefined,
        taskTitle,
        taskId,
      });

      // Auto-dispatch to agent
      fetch(`${missionControlUrl}/api/tasks/${taskId}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }).catch(err => {
        console.error(`[Scheduler] Auto-dispatch failed for task ${taskId}:`, err);
      });

      result.fired++;
      console.log(`[Scheduler] Fired schedule "${schedule.title}" → task ${taskId}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      result.errors.push(`Schedule ${schedule.id}: ${errMsg}`);
      console.error(`[Scheduler] Error firing schedule ${schedule.id}:`, err);

      // Record failed run
      run(
        `INSERT INTO scheduled_task_runs (id, scheduled_task_id, status, error_message, fired_at)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), schedule.id, 'failed', errMsg, now]
      );
    }
  }

  // Run daily usage check (non-blocking, won't affect scheduler result)
  checkUsageIfDue().catch((err) => {
    console.error('[Scheduler] Usage check error:', err);
  });

  return result;
}
