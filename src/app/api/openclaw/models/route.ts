import { NextRequest, NextResponse } from 'next/server';
import { getOpenClawClient } from '@/lib/openclaw/client';

interface ModelOption {
  id: string;
  provider: string;
  model: string;
  label: string;
}

const FALLBACK_MODELS: ModelOption[] = [
  {
    id: 'moonshot/kimi-k2.5',
    provider: 'moonshot',
    model: 'kimi-k2.5',
    label: 'moonshot / kimi-k2.5',
  },
  {
    id: 'anthropic/claude-sonnet-4-5',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    label: 'anthropic / claude-sonnet-4-5',
  },
];

function parseModelId(modelId: string): ModelOption | null {
  const trimmed = modelId.trim();
  if (!trimmed.includes('/')) return null;
  const [provider, ...rest] = trimmed.split('/');
  const model = rest.join('/').trim();
  if (!provider || !model) return null;
  return {
    id: `${provider}/${model}`,
    provider,
    model,
    label: `${provider} / ${model}`,
  };
}

function dedupeModels(models: ModelOption[]): ModelOption[] {
  const byId = new Map<string, ModelOption>();
  for (const model of models) {
    byId.set(model.id, model);
  }
  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export async function GET(request: NextRequest) {
  const providerFilter = request.nextUrl.searchParams.get('provider')?.trim().toLowerCase() || '';

  try {
    const client = getOpenClawClient();
    if (!client.isConnected()) {
      try {
        await client.connect();
      } catch {
        return NextResponse.json(
          {
            models: FALLBACK_MODELS.filter((m) => !providerFilter || m.provider === providerFilter),
            providers: Array.from(new Set(FALLBACK_MODELS.map((m) => m.provider))).sort(),
            source: 'fallback',
            error: 'Failed to connect to OpenClaw Gateway',
          },
          { status: 200 }
        );
      }
    }

    const discovered: ModelOption[] = [];
    let source = 'fallback';

    // Attempt 1: models.list
    try {
      const modelsList = await client.call<unknown>('models.list');
      if (Array.isArray(modelsList)) {
        for (const item of modelsList) {
          if (typeof item === 'string') {
            const parsed = parseModelId(item);
            if (parsed) discovered.push(parsed);
          } else if (item && typeof item === 'object') {
            const maybe = item as { id?: string; model?: string; provider?: string; name?: string };
            if (maybe.id) {
              const parsed = parseModelId(maybe.id);
              if (parsed) discovered.push(parsed);
            } else if (maybe.provider && maybe.model) {
              const parsed = parseModelId(`${maybe.provider}/${maybe.model}`);
              if (parsed) discovered.push(parsed);
            } else if (maybe.name) {
              const parsed = parseModelId(maybe.name);
              if (parsed) discovered.push(parsed);
            }
          }
        }
      } else if (modelsList && typeof modelsList === 'object') {
        const wrapped = modelsList as { models?: unknown[] };
        if (Array.isArray(wrapped.models)) {
          for (const item of wrapped.models) {
            if (typeof item === 'string') {
              const parsed = parseModelId(item);
              if (parsed) discovered.push(parsed);
            } else if (item && typeof item === 'object') {
              const maybe = item as { id?: string; model?: string; provider?: string; name?: string };
              if (maybe.id) {
                const parsed = parseModelId(maybe.id);
                if (parsed) discovered.push(parsed);
              } else if (maybe.provider && maybe.model) {
                const parsed = parseModelId(`${maybe.provider}/${maybe.model}`);
                if (parsed) discovered.push(parsed);
              } else if (maybe.name) {
                const parsed = parseModelId(maybe.name);
                if (parsed) discovered.push(parsed);
              }
            }
          }
        }
      }

      if (discovered.length > 0) {
        source = 'models.list';
      }
    } catch {
      // Fallback to other methods
    }

    // Attempt 2: providers.list
    if (discovered.length === 0) {
      try {
        const providersList = await client.call<unknown>('providers.list');
        if (Array.isArray(providersList)) {
          for (const providerEntry of providersList) {
            if (!providerEntry || typeof providerEntry !== 'object') continue;
            const p = providerEntry as { id?: string; name?: string; provider?: string; models?: unknown[] };
            const provider = (p.id || p.name || p.provider || '').toLowerCase();
            if (!provider || !Array.isArray(p.models)) continue;
            for (const modelEntry of p.models) {
              if (typeof modelEntry === 'string') {
                const parsed = parseModelId(`${provider}/${modelEntry}`);
                if (parsed) discovered.push(parsed);
              } else if (modelEntry && typeof modelEntry === 'object') {
                const m = modelEntry as { id?: string; name?: string; model?: string };
                const name = m.id || m.name || m.model;
                if (!name) continue;
                const fullName = name.includes('/') ? name : `${provider}/${name}`;
                const parsed = parseModelId(fullName);
                if (parsed) discovered.push(parsed);
              }
            }
          }
        }
        if (discovered.length > 0) {
          source = 'providers.list';
        }
      } catch {
        // Continue
      }
    }

    // Attempt 3: sessions.list defaults + active sessions
    if (discovered.length === 0) {
      try {
        const sessions = await client.call<unknown>('sessions.list');
        if (sessions && typeof sessions === 'object') {
          const s = sessions as {
            defaults?: { modelProvider?: string; model?: string };
            sessions?: Array<{ modelProvider?: string; model?: string }>;
          };

          const defaultProvider = s.defaults?.modelProvider;
          const defaultModel = s.defaults?.model;
          if (defaultProvider && defaultModel) {
            const parsed = parseModelId(`${defaultProvider}/${defaultModel}`);
            if (parsed) discovered.push(parsed);
          }

          for (const session of s.sessions || []) {
            if (!session.modelProvider || !session.model) continue;
            const parsed = parseModelId(`${session.modelProvider}/${session.model}`);
            if (parsed) discovered.push(parsed);
          }
        }
        if (discovered.length > 0) {
          source = 'sessions.list';
        }
      } catch {
        // Continue
      }
    }

    const merged = dedupeModels(discovered.length > 0 ? discovered : FALLBACK_MODELS);
    const filtered = providerFilter ? merged.filter((m) => m.provider === providerFilter) : merged;
    const providers = Array.from(new Set(merged.map((m) => m.provider))).sort();

    return NextResponse.json({
      models: filtered,
      providers,
      source,
    });
  } catch (error) {
    console.error('Failed to fetch OpenClaw models:', error);
    return NextResponse.json(
      {
        models: FALLBACK_MODELS.filter((m) => !providerFilter || m.provider === providerFilter),
        providers: Array.from(new Set(FALLBACK_MODELS.map((m) => m.provider))).sort(),
        source: 'fallback',
        error: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 200 }
    );
  }
}

