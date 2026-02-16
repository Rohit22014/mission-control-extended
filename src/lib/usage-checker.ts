/**
 * Usage Checker
 *
 * Calls OpenClaw gateway methods to get token/cost data across all providers.
 * - usage.cost → historical daily totals with cost breakdown (30d rolling)
 * - sessions.list → per-provider/model token breakdown from active sessions
 * - Model pricing stored in _settings table (editable, with known defaults)
 *
 * Sends a formatted report to Discord once per day.
 */

import { getOpenClawClient } from '@/lib/openclaw/client';
import { queryOne, run } from '@/lib/db';
import { sendUsageReport } from '@/lib/discord';

// OpenClaw response shapes
interface UsageCostDay {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  totalCost: number;
  inputCost: number;
  outputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  missingCostEntries: number;
}

interface UsageCostResponse {
  updatedAt: number;
  days: number;
  daily: UsageCostDay[];
  totals: UsageCostDay;
}

interface SessionInfo {
  key: string;
  modelProvider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface SessionsListResponse {
  count: number;
  defaults: { modelProvider: string; model: string };
  sessions: SessionInfo[];
}

export interface ModelPricing {
  input: number;   // cost per token
  output: number;  // cost per token
  cacheRead: number; // cost per token
}

export interface ProviderUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  sessionCount: number;
  estimatedCost: number;
}

export interface UsageData {
  totals: {
    totalTokens: number;
    input: number;
    output: number;
    cacheRead: number;
    totalCost: number;
  };
  daily: UsageCostDay[];
  byProvider: ProviderUsage[];
}

// Known model pricing (cost per token)
// Pricing source: https://platform.moonshot.ai/docs/pricing/chat
// Add new providers here as they're configured in OpenClaw
const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'moonshot/kimi-k2.5': {
    input: 0.0000006,    // $0.60 per 1M tokens
    output: 0.000003,    // $3.00 per 1M tokens
    cacheRead: 0.0000001, // $0.10 per 1M tokens
  },
  'anthropic/claude-sonnet-4-5-20250929': {
    input: 0.000003,     // $3.00 per 1M tokens
    output: 0.000015,    // $15.00 per 1M tokens
    cacheRead: 0.0000003, // $0.30 per 1M tokens
  },
  'anthropic/claude-haiku-4-5-20251001': {
    input: 0.0000008,    // $0.80 per 1M tokens
    output: 0.000004,    // $4.00 per 1M tokens
    cacheRead: 0.00000008, // $0.08 per 1M tokens
  },
};

/**
 * Get a setting value from the _settings table
 */
function getSetting(key: string): string | null {
  const row = queryOne<{ value: string }>('SELECT value FROM _settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

/**
 * Set a setting value in the _settings table
 */
function setSetting(key: string, value: string): void {
  run(
    `INSERT INTO _settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    [key, value]
  );
}

/**
 * Load model pricing. Checks _settings for overrides, then falls back to defaults.
 * Setting key: "model_pricing" → JSON map of "provider/model" → { input, output, cacheRead }
 */
function loadPricing(): Record<string, ModelPricing> {
  const pricing = { ...DEFAULT_PRICING };

  const override = getSetting('model_pricing');
  if (override) {
    try {
      const parsed = JSON.parse(override) as Record<string, ModelPricing>;
      Object.assign(pricing, parsed);
    } catch {
      console.warn('[UsageChecker] Invalid model_pricing setting, using defaults');
    }
  }

  return pricing;
}

/**
 * Check usage by calling OpenClaw gateway methods.
 */
export async function checkUsage(): Promise<UsageData> {
  const client = getOpenClawClient();

  if (!client.isConnected()) {
    try {
      await client.connect();
    } catch (err) {
      console.error('[UsageChecker] Failed to connect to OpenClaw:', err);
      throw new Error('Cannot connect to OpenClaw Gateway');
    }
  }

  const pricing = loadPricing();

  const result: UsageData = {
    totals: { totalTokens: 0, input: 0, output: 0, cacheRead: 0, totalCost: 0 },
    daily: [],
    byProvider: [],
  };

  // Get historical daily totals
  try {
    const cost = await client.call<UsageCostResponse>('usage.cost');
    if (cost?.totals) {
      result.totals = {
        totalTokens: cost.totals.totalTokens || 0,
        input: cost.totals.input || 0,
        output: cost.totals.output || 0,
        cacheRead: cost.totals.cacheRead || 0,
        totalCost: cost.totals.totalCost || 0,
      };
    }
    if (cost?.daily) {
      result.daily = cost.daily;
    }
  } catch (err) {
    console.warn('[UsageChecker] usage.cost failed:', err);
  }

  // Get per-provider/model breakdown from active sessions
  try {
    const sessions = await client.call<SessionsListResponse>('sessions.list');
    if (sessions?.sessions) {
      const byKey = new Map<string, ProviderUsage>();

      for (const s of sessions.sessions) {
        const provider = s.modelProvider || 'unknown';
        const model = s.model || 'unknown';
        const key = `${provider}/${model}`;

        const existing = byKey.get(key);
        if (existing) {
          existing.inputTokens += s.inputTokens || 0;
          existing.outputTokens += s.outputTokens || 0;
          existing.totalTokens += s.totalTokens || 0;
          existing.sessionCount++;
        } else {
          byKey.set(key, {
            provider,
            model,
            inputTokens: s.inputTokens || 0,
            outputTokens: s.outputTokens || 0,
            totalTokens: s.totalTokens || 0,
            sessionCount: 1,
            estimatedCost: 0,
          });
        }
      }

      // Calculate estimated cost per provider using pricing data
      byKey.forEach((usage, key) => {
        const price = pricing[key];
        if (price) {
          usage.estimatedCost =
            usage.inputTokens * price.input +
            usage.outputTokens * price.output;
        }
      });

      result.byProvider = Array.from(byKey.values()).sort((a, b) => b.totalTokens - a.totalTokens);
    }
  } catch (err) {
    console.warn('[UsageChecker] sessions.list failed:', err);
  }

  // Calculate total cost from historical data using pricing
  // (usage.cost may return 0 if OpenClaw config doesn't have pricing)
  if (result.totals.totalCost === 0 && result.totals.totalTokens > 0) {
    // If only one provider is active, use its pricing for historical totals
    if (result.byProvider.length > 0) {
      const main = result.byProvider[0];
      const price = pricing[`${main.provider}/${main.model}`];
      if (price) {
        result.totals.totalCost =
          result.totals.input * price.input +
          result.totals.output * price.output +
          result.totals.cacheRead * price.cacheRead;

        // Also calculate per-day costs
        for (const day of result.daily) {
          if (day.totalCost === 0) {
            day.totalCost =
              day.input * price.input +
              day.output * price.output +
              day.cacheRead * price.cacheRead;
          }
        }
      }
    }
  }

  return result;
}

/**
 * Check usage if it's due (once per day at the configured hour).
 * Called from the scheduler tick.
 */
export async function checkUsageIfDue(): Promise<void> {
  const checkHour = parseInt(process.env.USAGE_CHECK_HOUR || '9', 10);
  const now = new Date();
  const currentHour = now.getHours();

  // Only run during the configured hour
  if (currentHour !== checkHour) {
    return;
  }

  // Check if we already ran today
  const lastCheck = getSetting('last_usage_check');
  if (lastCheck) {
    const lastDate = new Date(lastCheck);
    const hoursSince = (now.getTime() - lastDate.getTime()) / (1000 * 60 * 60);
    if (hoursSince < 20) {
      return;
    }
  }

  console.log('[UsageChecker] Running daily usage check...');

  try {
    const data = await checkUsage();
    await sendUsageReport(data);

    setSetting('last_usage_check', now.toISOString());
    console.log('[UsageChecker] Daily usage check complete');
  } catch (err) {
    console.error('[UsageChecker] Daily usage check failed:', err);
  }
}
