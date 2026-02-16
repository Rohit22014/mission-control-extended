import { NextResponse } from 'next/server';
import { checkUsage } from '@/lib/usage-checker';
import { sendUsageReport } from '@/lib/discord';

/**
 * POST /api/usage/check
 * Manually trigger a usage check. Returns the report data and sends to Discord.
 */
export async function POST() {
  try {
    const data = await checkUsage();

    // Send to Discord
    await sendUsageReport(data);

    return NextResponse.json({
      success: true,
      data: {
        totals: data.totals,
        daily: data.daily,
        byProvider: data.byProvider,
      },
    });
  } catch (error) {
    console.error('[UsageCheck] Manual check failed:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to check usage' },
      { status: 500 }
    );
  }
}
