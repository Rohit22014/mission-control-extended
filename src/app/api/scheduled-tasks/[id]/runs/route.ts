import { NextRequest, NextResponse } from 'next/server';
import { queryAll } from '@/lib/db';
import type { ScheduledTaskRun } from '@/lib/types';

// GET /api/scheduled-tasks/[id]/runs - Get run history
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const offset = parseInt(searchParams.get('offset') || '0', 10);

    const runs = queryAll<ScheduledTaskRun & { task_title?: string; task_status?: string }>(
      `SELECT r.*, t.title as task_title, t.status as task_status
       FROM scheduled_task_runs r
       LEFT JOIN tasks t ON r.task_id = t.id
       WHERE r.scheduled_task_id = ?
       ORDER BY r.fired_at DESC
       LIMIT ? OFFSET ?`,
      [id, limit, offset]
    );

    return NextResponse.json(runs);
  } catch (error) {
    console.error('Failed to fetch scheduled task runs:', error);
    return NextResponse.json({ error: 'Failed to fetch runs' }, { status: 500 });
  }
}
