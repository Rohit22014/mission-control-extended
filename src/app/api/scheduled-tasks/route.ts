import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { queryAll, run } from '@/lib/db';
import { broadcast } from '@/lib/events';
import { computeNextRun } from '@/lib/scheduler';
import type { ScheduledTask, CreateScheduledTaskRequest } from '@/lib/types';

// GET /api/scheduled-tasks - List all scheduled tasks
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const workspaceId = searchParams.get('workspace_id');

    let sql = `
      SELECT st.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
      FROM scheduled_tasks st
      LEFT JOIN agents a ON st.assigned_agent_id = a.id
      WHERE 1=1
    `;
    const params: unknown[] = [];

    if (workspaceId) {
      sql += ' AND st.workspace_id = ?';
      params.push(workspaceId);
    }

    sql += ' ORDER BY st.created_at DESC';

    const schedules = queryAll<ScheduledTask>(sql, params);
    return NextResponse.json(schedules);
  } catch (error) {
    console.error('Failed to fetch scheduled tasks:', error);
    return NextResponse.json({ error: 'Failed to fetch scheduled tasks' }, { status: 500 });
  }
}

// POST /api/scheduled-tasks - Create a new scheduled task
export async function POST(request: NextRequest) {
  try {
    const body: CreateScheduledTaskRequest & { workspace_id?: string } = await request.json();

    if (!body.title) {
      return NextResponse.json({ error: 'Title is required' }, { status: 400 });
    }
    if (!body.assigned_agent_id) {
      return NextResponse.json({ error: 'Assigned agent is required' }, { status: 400 });
    }
    if (!body.schedule_type) {
      return NextResponse.json({ error: 'Schedule type is required' }, { status: 400 });
    }
    if (body.schedule_type === 'custom' && !body.cron_expression) {
      return NextResponse.json({ error: 'Cron expression is required for custom schedule' }, { status: 400 });
    }

    const id = uuidv4();
    const now = new Date().toISOString();
    const workspaceId = body.workspace_id || 'default';
    const scheduleHour = body.schedule_hour ?? 9;
    const scheduleMinute = body.schedule_minute ?? 0;

    // Compute next run time
    const nextRunAt = computeNextRun(
      body.schedule_type,
      scheduleHour,
      scheduleMinute,
      body.cron_expression || undefined
    );

    run(
      `INSERT INTO scheduled_tasks (id, workspace_id, title, description, priority, assigned_agent_id, schedule_type, cron_expression, schedule_hour, schedule_minute, enabled, next_run_at, run_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        workspaceId,
        body.title,
        body.description || null,
        body.priority || 'normal',
        body.assigned_agent_id,
        body.schedule_type,
        body.cron_expression || null,
        scheduleHour,
        scheduleMinute,
        1,
        nextRunAt,
        0,
        now,
        now,
      ]
    );

    // Fetch created record with agent join
    const schedule = queryAll<ScheduledTask>(
      `SELECT st.*, a.name as assigned_agent_name, a.avatar_emoji as assigned_agent_emoji
       FROM scheduled_tasks st
       LEFT JOIN agents a ON st.assigned_agent_id = a.id
       WHERE st.id = ?`,
      [id]
    )[0];

    if (schedule) {
      broadcast({ type: 'scheduled_task_created', payload: schedule });
    }

    return NextResponse.json(schedule, { status: 201 });
  } catch (error) {
    console.error('Failed to create scheduled task:', error);
    return NextResponse.json({ error: 'Failed to create scheduled task' }, { status: 500 });
  }
}
