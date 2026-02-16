import { NextResponse } from 'next/server';
import { tickScheduler } from '@/lib/scheduler';

// POST /api/scheduler/tick - Trigger scheduler check
export async function POST() {
  try {
    const result = await tickScheduler();
    return NextResponse.json(result);
  } catch (error) {
    console.error('Scheduler tick failed:', error);
    return NextResponse.json(
      { error: 'Scheduler tick failed' },
      { status: 500 }
    );
  }
}
