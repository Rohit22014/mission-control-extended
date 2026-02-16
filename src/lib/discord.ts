/**
 * Discord Webhook Integration
 *
 * Sends notifications to Discord channels via webhooks.
 * Two modes:
 * 1. Global live feed webhook - all events go here (DISCORD_LIVEFEED_WEBHOOK_URL)
 * 2. Per-agent webhook - agent-specific task completions
 */

interface DiscordEmbed {
  title?: string;
  description?: string;
  color?: number;
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
  timestamp?: string;
}

interface DiscordWebhookPayload {
  content?: string;
  username?: string;
  avatar_url?: string;
  embeds?: DiscordEmbed[];
}

async function sendWebhook(webhookUrl: string, payload: DiscordWebhookPayload): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Discord webhook failed (${res.status}): ${text}`);
  }
}

// Color constants for embeds
const COLORS = {
  green: 0x22c55e,
  blue: 0x3b82f6,
  yellow: 0xeab308,
  red: 0xef4444,
  purple: 0xa855f7,
  cyan: 0x06b6d4,
  gray: 0x6b7280,
};

/**
 * Send a task completion notification to an agent's Discord channel
 */
export async function sendAgentDiscordNotification(
  webhookUrl: string,
  agentName: string,
  agentEmoji: string,
  taskTitle: string,
  summary: string
): Promise<void> {
  await sendWebhook(webhookUrl, {
    username: `${agentName} (Mission Control)`,
    embeds: [{
      title: `${agentEmoji} Task Complete`,
      description: summary,
      color: COLORS.green,
      fields: [
        { name: 'Task', value: taskTitle, inline: true },
        { name: 'Agent', value: agentName, inline: true },
      ],
      timestamp: new Date().toISOString(),
    }],
  });
}

/**
 * Send a live feed event to the global Discord channel
 */
export async function sendLiveFeedDiscord(
  eventType: string,
  message: string,
  metadata?: {
    agentName?: string;
    agentEmoji?: string;
    taskTitle?: string;
    taskId?: string;
    priority?: string;
  }
): Promise<void> {
  const webhookUrl = process.env.DISCORD_LIVEFEED_WEBHOOK_URL;
  if (!webhookUrl) return;

  const colorMap: Record<string, number> = {
    task_created: COLORS.blue,
    task_assigned: COLORS.yellow,
    task_dispatched: COLORS.cyan,
    task_status_changed: COLORS.purple,
    task_completed: COLORS.green,
    agent_status_changed: COLORS.gray,
    agent_joined: COLORS.blue,
  };

  const emojiMap: Record<string, string> = {
    task_created: '📋',
    task_assigned: '👤',
    task_dispatched: '🚀',
    task_status_changed: '🔄',
    task_completed: '✅',
    agent_status_changed: '🤖',
    agent_joined: '👋',
  };

  const emoji = emojiMap[eventType] || '📌';
  const color = colorMap[eventType] || COLORS.gray;

  const fields: { name: string; value: string; inline?: boolean }[] = [];
  if (metadata?.taskTitle) {
    fields.push({ name: 'Task', value: metadata.taskTitle, inline: true });
  }
  if (metadata?.agentName) {
    fields.push({ name: 'Agent', value: `${metadata.agentEmoji || '🤖'} ${metadata.agentName}`, inline: true });
  }
  if (metadata?.priority && metadata.priority !== 'normal') {
    fields.push({ name: 'Priority', value: metadata.priority.toUpperCase(), inline: true });
  }

  try {
    await sendWebhook(webhookUrl, {
      username: 'Mission Control',
      embeds: [{
        title: `${emoji} ${eventType.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`,
        description: message,
        color,
        fields: fields.length > 0 ? fields : undefined,
        timestamp: new Date().toISOString(),
      }],
    });
  } catch (err) {
    console.warn('[Discord] Failed to send live feed event:', err);
  }
}

/**
 * Format a token count for display (e.g. 8143042 → "8.1M")
 */
function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

/**
 * Format a dollar cost for display
 */
function formatCost(n: number): string {
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  if (n > 0) return `$${n.toFixed(6)}`;
  return '$0.00';
}

/**
 * Send a daily usage report to the global Discord channel.
 * Shows per-provider/model breakdown with costs + historical totals.
 */
export async function sendUsageReport(data: {
  totals: { totalTokens: number; input: number; output: number; cacheRead: number; totalCost: number };
  daily: { date: string; totalTokens: number; input: number; output: number; cacheRead: number; totalCost: number }[];
  byProvider: { provider: string; model: string; inputTokens: number; outputTokens: number; totalTokens: number; sessionCount: number; estimatedCost: number }[];
}): Promise<void> {
  const webhookUrl = process.env.DISCORD_LIVEFEED_WEBHOOK_URL;
  if (!webhookUrl) return;

  const { totals, daily, byProvider } = data;
  const fields: { name: string; value: string; inline?: boolean }[] = [];

  // Per-provider/model breakdown with cost
  if (byProvider.length > 0) {
    for (const p of byProvider) {
      const providerLabel = p.provider.charAt(0).toUpperCase() + p.provider.slice(1);
      const lines = [
        `**${formatTokens(p.totalTokens)}** total tokens`,
        `${formatTokens(p.inputTokens)} in / ${formatTokens(p.outputTokens)} out`,
        `${p.sessionCount} session${p.sessionCount !== 1 ? 's' : ''}`,
      ];
      if (p.estimatedCost > 0) {
        lines.push(`Est. cost: **${formatCost(p.estimatedCost)}**`);
      }
      fields.push({
        name: `${providerLabel} / ${p.model}`,
        value: lines.join('\n'),
        inline: true,
      });
    }
  }

  // Historical totals (30d rolling from usage.cost)
  const totalLines = [
    `**${formatTokens(totals.totalTokens)}** tokens`,
    `${formatTokens(totals.input)} in / ${formatTokens(totals.output)} out`,
  ];
  if (totals.cacheRead > 0) totalLines.push(`${formatTokens(totals.cacheRead)} cache`);
  if (totals.totalCost > 0) totalLines.push(`Est. cost: **${formatCost(totals.totalCost)}**`);
  fields.push({ name: 'Total (30d history)', value: totalLines.join('\n'), inline: true });

  // Recent daily breakdown (last 5 days max) with cost
  if (daily.length > 0) {
    const recentDays = daily.slice(-5);
    const breakdown = recentDays
      .map((d) => {
        const costStr = d.totalCost > 0 ? ` — ${formatCost(d.totalCost)}` : '';
        return `**${d.date}**: ${formatTokens(d.totalTokens)} (${formatTokens(d.input)} in / ${formatTokens(d.output)} out)${costStr}`;
      })
      .join('\n');
    fields.push({ name: 'Recent Days', value: breakdown });
  }

  try {
    await sendWebhook(webhookUrl, {
      username: 'Mission Control',
      embeds: [{
        title: '📊 Daily Usage Report',
        description: byProvider.length > 0
          ? `Usage across ${byProvider.length} provider${byProvider.length !== 1 ? 's' : ''}`
          : 'Token usage across all OpenClaw providers',
        color: COLORS.blue,
        fields,
        timestamp: new Date().toISOString(),
      }],
    });
  } catch (err) {
    console.warn('[Discord] Failed to send usage report:', err);
  }
}
