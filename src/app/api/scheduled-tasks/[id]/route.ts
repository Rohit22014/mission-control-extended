import { NextRequest, NextResponse } from 'next/server';
import { queryOne, queryAll, run } from '@/lib/db';
import { broadcast } from '@/lib/events';
import { computeNextRun } from '@/lib/scheduler';
import type { ScheduledTask, UpdateScheduledTaskRequest } from '@/lib/types';

// GET /api/scheduled-tasks/[id]
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const schedule = queryOne<ScheduledTask>(
      `SELECT st.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
       FROM scheduled_tasks st
       LEFT JOIN agents a ON st.assigned_agent_id = a.id
       WHERE st.id = ?`,
      [id]
    );

    if (!schedule) {
      return NextResponse.json({ error: 'Scheduled task not found' }, { status: 404 });
    }

    return NextResponse.json(schedule);
  } catch (error) {
    console.error('Failed to fetch scheduled task:', error);
    return NextResponse.json({ error: 'Failed to fetch scheduled task' }, { status: 500 });
  }
}

// PATCH /api/scheduled-tasks/[id]
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: UpdateScheduledTaskRequest = await request.json();

    const existing = queryOne<ScheduledTask>('SELECT * FROM scheduled_tasks WHERE id = ?', [id]);
    if (!existing) {
      return NextResponse.json({ error: 'Scheduled task not found' }, { status: 404 });
    }

    const updates: string[] = [];
    const values: unknown[] = [];
    let scheduleChanged = false;

    if (body.title !== undefined) {
      updates.push('title = ?');
      values.push(body.title);
    }
    if (body.description !== undefined) {
      updates.push('description = ?');
      values.push(body.description);
    }
    if (body.priority !== undefined) {
      updates.push('priority = ?');
      values.push(body.priority);
    }
    if (body.assigned_agent_id !== undefined) {
      updates.push('assigned_agent_id = ?');
      values.push(body.assigned_agent_id);
    }
    if (body.schedule_type !== undefined) {
      updates.push('schedule_type = ?');
      values.push(body.schedule_type);
      scheduleChanged = true;
    }
    if (body.cron_expression !== undefined) {
      updates.push('cron_expression = ?');
      values.push(body.cron_expression);
      scheduleChanged = true;
    }
    if (body.schedule_hour !== undefined) {
      updates.push('schedule_hour = ?');
      values.push(body.schedule_hour);
      scheduleChanged = true;
    }
    if (body.schedule_minute !== undefined) {
      updates.push('schedule_minute = ?');
      values.push(body.schedule_minute);
      scheduleChanged = true;
    }
    if (body.enabled !== undefined) {
      updates.push('enabled = ?');
      values.push(body.enabled ? 1 : 0);
      // Re-enabling should recompute next run
      if (body.enabled && !existing.enabled) {
        scheduleChanged = true;
      }
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: 'No updates provided' }, { status: 400 });
    }

    // Recompute next_run_at if schedule parameters changed
    if (scheduleChanged) {
      const scheduleType = body.schedule_type ?? existing.schedule_type;
      const hour = body.schedule_hour ?? existing.schedule_hour;
      const minute = body.schedule_minute ?? existing.schedule_minute;
      const cron = body.cron_expression !== undefined ? body.cron_expression : existing.cron_expression;

      const nextRun = computeNextRun(scheduleType, hour, minute, cron || undefined);
      updates.push('next_run_at = ?');
      values.push(nextRun);
    }

    const now = new Date().toISOString();
    updates.push('updated_at = ?');
    values.push(now);
    values.push(id);

    run(`UPDATE scheduled_tasks SET ${updates.join(', ')} WHERE id = ?`, values);

    const schedule = queryOne<ScheduledTask>(
      `SELECT st.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
       FROM scheduled_tasks st
       LEFT JOIN agents a ON st.assigned_agent_id = a.id
       WHERE st.id = ?`,
      [id]
    );

    if (schedule) {
      broadcast({ type: 'scheduled_task_updated', payload: schedule });
    }

    return NextResponse.json(schedule);
  } catch (error) {
    console.error('Failed to update scheduled task:', error);
    return NextResponse.json({ error: 'Failed to update scheduled task' }, { status: 500 });
  }
}

// DELETE /api/scheduled-tasks/[id]
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const existing = queryOne<ScheduledTask>('SELECT * FROM scheduled_tasks WHERE id = ?', [id]);

    if (!existing) {
      return NextResponse.json({ error: 'Scheduled task not found' }, { status: 404 });
    }

    // Runs cascade on delete
    run('DELETE FROM scheduled_tasks WHERE id = ?', [id]);

    broadcast({ type: 'scheduled_task_deleted', payload: { id } });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete scheduled task:', error);
    return NextResponse.json({ error: 'Failed to delete scheduled task' }, { status: 500 });
  }
}
