'use client';

import { useState } from 'react';
import { X, Plus, Clock, Pause, Play } from 'lucide-react';
import { useMissionControl } from '@/lib/store';
import { ScheduledTaskModal } from './ScheduledTaskModal';
import type { ScheduledTask, ScheduleType } from '@/lib/types';

interface ScheduledTasksPanelProps {
  onClose: () => void;
  workspaceId?: string;
}

function describeSchedule(type: ScheduleType, hour: number, minute: number, cron?: string): string {
  const timeStr = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`;
  switch (type) {
    case 'hourly': return 'Every hour';
    case 'daily': return `Daily at ${timeStr}`;
    case 'weekly_monday': return `Mondays at ${timeStr}`;
    case 'weekdays': return `Weekdays at ${timeStr}`;
    case 'monthly': return `Monthly (1st) at ${timeStr}`;
    case 'custom': return cron || 'Custom';
    default: return 'Unknown';
  }
}

export function ScheduledTasksPanel({ onClose, workspaceId }: ScheduledTasksPanelProps) {
  const { scheduledTasks, updateScheduledTask } = useMissionControl();
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduledTask | null>(null);

  const handleToggleEnabled = async (schedule: ScheduledTask) => {
    try {
      const res = await fetch(`/api/scheduled-tasks/${schedule.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !schedule.enabled }),
      });
      if (res.ok) {
        const updated = await res.json();
        updateScheduledTask(updated);
      }
    } catch (error) {
      console.error('Failed to toggle schedule:', error);
    }
  };

  return (
    <>
      <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
        <div className="bg-mc-bg-secondary rounded-xl border border-mc-border w-full max-w-2xl max-h-[80vh] flex flex-col shadow-2xl">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b border-mc-border">
            <div className="flex items-center gap-2">
              <Clock className="w-5 h-5 text-mc-accent-purple" />
              <h2 className="text-base font-semibold">Scheduled Tasks</h2>
              <span className="text-xs bg-mc-bg-tertiary px-2 py-0.5 rounded text-mc-text-secondary">
                {scheduledTasks.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowCreateModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-mc-accent-purple text-white rounded text-sm font-medium hover:bg-mc-accent-purple/90"
              >
                <Plus className="w-3.5 h-3.5" />
                New Schedule
              </button>
              <button onClick={onClose} className="text-mc-text-secondary hover:text-mc-text">
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4">
            {scheduledTasks.length === 0 ? (
              <div className="text-center py-12">
                <Clock className="w-12 h-12 text-mc-text-secondary/30 mx-auto mb-3" />
                <p className="text-sm text-mc-text-secondary mb-1">No scheduled tasks</p>
                <p className="text-xs text-mc-text-secondary/60">
                  Create a schedule to automate recurring agent tasks
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {scheduledTasks.map((schedule) => (
                  <div
                    key={schedule.id}
                    className="flex items-center gap-3 p-3 bg-mc-bg rounded-lg border border-mc-border/50 hover:border-mc-border transition-colors cursor-pointer group"
                    onClick={() => setEditingSchedule(schedule)}
                  >
                    {/* Enable/Disable toggle */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleEnabled(schedule);
                      }}
                      className={`flex-shrink-0 p-1.5 rounded transition-colors ${
                        schedule.enabled
                          ? 'text-mc-accent-green hover:bg-mc-accent-green/10'
                          : 'text-mc-text-secondary hover:bg-mc-bg-tertiary'
                      }`}
                      title={schedule.enabled ? 'Pause schedule' : 'Resume schedule'}
                    >
                      {schedule.enabled ? (
                        <Pause className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4" />
                      )}
                    </button>

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className={`text-sm font-medium truncate ${
                          !schedule.enabled ? 'text-mc-text-secondary' : ''
                        }`}>
                          {schedule.title}
                        </h3>
                        {!schedule.enabled && (
                          <span className="text-[10px] uppercase tracking-wider text-mc-text-secondary bg-mc-bg-tertiary px-1.5 py-0.5 rounded">
                            Paused
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5">
                        <span className="text-xs text-mc-text-secondary">
                          {describeSchedule(schedule.schedule_type, schedule.schedule_hour, schedule.schedule_minute, schedule.cron_expression || undefined)}
                        </span>
                        {schedule.assigned_agent_name && (
                          <span className="text-xs text-mc-text-secondary">
                            {schedule.assigned_agent_emoji} {schedule.assigned_agent_name}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Stats */}
                    <div className="flex-shrink-0 text-right">
                      {schedule.next_run_at && schedule.enabled && (
                        <p className="text-xs text-mc-text-secondary">
                          Next: {new Date(schedule.next_run_at).toLocaleString(undefined, {
                            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                          })}
                        </p>
                      )}
                      <p className="text-[10px] text-mc-text-secondary/60">
                        {schedule.run_count} run{schedule.run_count !== 1 ? 's' : ''}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sub-modals */}
      {showCreateModal && (
        <ScheduledTaskModal
          onClose={() => setShowCreateModal(false)}
          workspaceId={workspaceId}
        />
      )}
      {editingSchedule && (
        <ScheduledTaskModal
          schedule={editingSchedule}
          onClose={() => setEditingSchedule(null)}
          workspaceId={workspaceId}
        />
      )}
    </>
  );
}
