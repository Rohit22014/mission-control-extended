import { NextResponse } from 'next/server';
import { getOpenClawClient } from '@/lib/openclaw/client';

interface MethodProbe {
  available: boolean;
  reason: string;
}

function methodMissing(message: string): boolean {
  const text = message.toLowerCase();
  return text.includes('method not found') || text.includes('unknown method') || text.includes('-32601');
}

async function probeMethod(
  client: ReturnType<typeof getOpenClawClient>,
  method: string
): Promise<MethodProbe> {
  try {
    await client.call(method);
    return { available: true, reason: 'call_succeeded' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown_error';
    if (methodMissing(message)) {
      return { available: false, reason: message };
    }
    // Invalid params / permission errors still prove the method exists.
    return { available: true, reason: message };
  }
}

// GET /api/openclaw/capabilities - discover available OpenClaw RPC methods
export async function GET() {
  const client = getOpenClawClient();

  if (!client.isConnected()) {
    try {
      await client.connect();
    } catch (error) {
      return NextResponse.json(
        {
          connected: false,
          gateway_url: process.env.OPENCLAW_GATEWAY_URL || 'ws://127.0.0.1:18789',
          error: error instanceof Error ? error.message : 'Failed to connect',
          probes: {},
          model_discovery_order: ['models.list', 'providers.list', 'sessions.list'],
        },
        { status: 200 }
      );
    }
  }

  const [modelsList, providersList, sessionsList, usageCost] = await Promise.all([
    probeMethod(client, 'models.list'),
    probeMethod(client, 'providers.list'),
    probeMethod(client, 'sessions.list'),
    probeMethod(client, 'usage.cost'),
  ]);

  const source =
    modelsList.available ? 'models.list' :
      providersList.available ? 'providers.list' :
        sessionsList.available ? 'sessions.list' :
          'fallback';

  return NextResponse.json({
    connected: true,
    gateway_url: process.env.OPENCLAW_GATEWAY_URL || 'ws://127.0.0.1:18789',
    probes: {
      'models.list': modelsList,
      'providers.list': providersList,
      'sessions.list': sessionsList,
      'usage.cost': usageCost,
    },
    model_discovery_order: ['models.list', 'providers.list', 'sessions.list'],
    recommended_model_source: source,
    checked_at: new Date().toISOString(),
  });
}

