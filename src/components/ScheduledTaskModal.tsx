'use client';

import { useState, useEffect } from 'react';
import { X, Save, Trash2, History } from 'lucide-react';
import { useMissionControl } from '@/lib/store';
import type { ScheduledTask, ScheduleType, TaskPriority, ScheduledTaskRun } from '@/lib/types';

interface ScheduledTaskModalProps {
  schedule?: ScheduledTask;
  onClose: () => void;
  workspaceId?: string;
}

const SCHEDULE_PRESETS: { value: ScheduleType; label: string }[] = [
  { value: 'hourly', label: 'Every hour' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly_monday', label: 'Every Monday' },
  { value: 'weekdays', label: 'Weekdays (Mon-Fri)' },
  { value: 'monthly', label: '1st of every month' },
  { value: 'custom', label: 'Custom cron' },
];

type TabType = 'settings' | 'history';

export function ScheduledTaskModal({ schedule, onClose, workspaceId }: ScheduledTaskModalProps) {
  const { agents, addScheduledTask, updateScheduledTask, removeScheduledTask } = useMissionControl();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>('settings');
  const [runs, setRuns] = useState<ScheduledTaskRun[]>([]);

  const [form, setForm] = useState({
    title: schedule?.title || '',
    description: schedule?.description || '',
    priority: (schedule?.priority || 'normal') as TaskPriority,
    assigned_agent_id: schedule?.assigned_agent_id || '',
    schedule_type: (schedule?.schedule_type || 'daily') as ScheduleType,
    cron_expression: schedule?.cron_expression || '',
    schedule_hour: schedule?.schedule_hour ?? 9,
    schedule_minute: schedule?.schedule_minute ?? 0,
    enabled: schedule?.enabled ?? true,
  });

  // Fetch run history for existing schedules
  useEffect(() => {
    if (schedule) {
      fetch(`/api/scheduled-tasks/${schedule.id}/runs?limit=10`)
        .then(res => res.json())
        .then(data => setRuns(Array.isArray(data) ? data : []))
        .catch(() => {});
    }
  }, [schedule]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const url = schedule ? `/api/scheduled-tasks/${schedule.id}` : '/api/scheduled-tasks';
      const method = schedule ? 'PATCH' : 'POST';

      const payload = {
        ...form,
        workspace_id: workspaceId || schedule?.workspace_id || 'default',
        assigned_agent_id: form.assigned_agent_id || null,
      };

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        const saved = await res.json();
        if (schedule) {
          updateScheduledTask(saved);
        } else {
          addScheduledTask(saved);
        }
        onClose();
      }
    } catch (error) {
      console.error('Failed to save scheduled task:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!schedule || !confirm('Delete this scheduled task?')) return;

    try {
      const res = await fetch(`/api/scheduled-tasks/${schedule.id}`, { method: 'DELETE' });
      if (res.ok) {
        removeScheduledTask(schedule.id);
        onClose();
      }
    } catch (error) {
      console.error('Failed to delete scheduled task:', error);
    }
  };

  const showTimePicker = form.schedule_type !== 'hourly' && form.schedule_type !== 'custom';

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-mc-bg-secondary rounded-xl border border-mc-border w-full max-w-lg max-h-[85vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-mc-border">
          <h2 className="text-base font-semibold">
            {schedule ? 'Edit Schedule' : 'New Scheduled Task'}
          </h2>
          <button onClick={onClose} className="text-mc-text-secondary hover:text-mc-text">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs (only for edit mode) */}
        {schedule && (
          <div className="flex border-b border-mc-border">
            <button
              onClick={() => setActiveTab('settings')}
              className={`flex-1 px-4 py-2 text-sm font-medium transition-colors ${
                activeTab === 'settings'
                  ? 'text-mc-accent border-b-2 border-mc-accent'
                  : 'text-mc-text-secondary hover:text-mc-text'
              }`}
            >
              Settings
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`flex-1 px-4 py-2 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
                activeTab === 'history'
                  ? 'text-mc-accent border-b-2 border-mc-accent'
                  : 'text-mc-text-secondary hover:text-mc-text'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Run History
            </button>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {activeTab === 'settings' ? (
            <form onSubmit={handleSubmit} id="schedule-form" className="space-y-4">
              {/* Title */}
              <div>
                <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                  Task Title
                </label>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm(prev => ({ ...prev, title: e.target.value }))}
                  placeholder="e.g., Daily market analysis"
                  className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm focus:border-mc-accent focus:outline-none"
                  required
                />
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                  Description
                </label>
                <textarea
                  value={form.description}
                  onChange={(e) => setForm(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="What should the agent do each time?"
                  rows={3}
                  className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm focus:border-mc-accent focus:outline-none resize-none"
                />
              </div>

              {/* Agent + Priority row */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                    Assign to Agent
                  </label>
                  <select
                    value={form.assigned_agent_id}
                    onChange={(e) => setForm(prev => ({ ...prev, assigned_agent_id: e.target.value }))}
                    className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm focus:border-mc-accent focus:outline-none"
                    required
                  >
                    <option value="">Select agent...</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.avatar_emoji} {agent.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                    Priority
                  </label>
                  <select
                    value={form.priority}
                    onChange={(e) => setForm(prev => ({ ...prev, priority: e.target.value as TaskPriority }))}
                    className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm focus:border-mc-accent focus:outline-none"
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              {/* Schedule Type */}
              <div>
                <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                  Schedule
                </label>
                <select
                  value={form.schedule_type}
                  onChange={(e) => setForm(prev => ({ ...prev, schedule_type: e.target.value as ScheduleType }))}
                  className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm focus:border-mc-accent focus:outline-none"
                >
                  {SCHEDULE_PRESETS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Time Picker (for daily/weekly/monthly) */}
              {showTimePicker && (
                <div>
                  <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                    Time
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={form.schedule_hour}
                      onChange={(e) => setForm(prev => ({ ...prev, schedule_hour: parseInt(e.target.value) || 0 }))}
                      className="w-20 px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm text-center focus:border-mc-accent focus:outline-none"
                    />
                    <span className="text-mc-text-secondary font-bold">:</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={form.schedule_minute}
                      onChange={(e) => setForm(prev => ({ ...prev, schedule_minute: parseInt(e.target.value) || 0 }))}
                      className="w-20 px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm text-center focus:border-mc-accent focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* Cron Expression (for custom) */}
              {form.schedule_type === 'custom' && (
                <div>
                  <label className="block text-xs font-medium text-mc-text-secondary mb-1">
                    Cron Expression
                  </label>
                  <input
                    type="text"
                    value={form.cron_expression}
                    onChange={(e) => setForm(prev => ({ ...prev, cron_expression: e.target.value }))}
                    placeholder="0 9 * * 1-5"
                    className="w-full px-3 py-2 bg-mc-bg border border-mc-border rounded-lg text-sm font-mono focus:border-mc-accent focus:outline-none"
                    required
                  />
                  <p className="text-xs text-mc-text-secondary mt-1">
                    Format: minute hour day-of-month month day-of-week
                  </p>
                </div>
              )}

              {/* Enabled toggle (edit mode only) */}
              {schedule && (
                <div className="flex items-center justify-between py-2 px-3 bg-mc-bg rounded-lg border border-mc-border">
                  <span className="text-sm">Enabled</span>
                  <button
                    type="button"
                    onClick={() => setForm(prev => ({ ...prev, enabled: !prev.enabled }))}
                    className={`relative w-10 h-5 rounded-full transition-colors ${
                      form.enabled ? 'bg-mc-accent-green' : 'bg-mc-bg-tertiary'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                        form.enabled ? 'translate-x-5' : ''
                      }`}
                    />
                  </button>
                </div>
              )}

              {/* Schedule info */}
              {schedule && (
                <div className="text-xs text-mc-text-secondary space-y-1 pt-2 border-t border-mc-border">
                  {schedule.next_run_at && (
                    <p>Next run: {new Date(schedule.next_run_at).toLocaleString()}</p>
                  )}
                  {schedule.last_run_at && (
                    <p>Last run: {new Date(schedule.last_run_at).toLocaleString()}</p>
                  )}
                  <p>Total runs: {schedule.run_count}</p>
                </div>
              )}
            </form>
          ) : (
            /* Run History Tab */
            <div className="space-y-2">
              {runs.length === 0 ? (
                <p className="text-sm text-mc-text-secondary text-center py-8">
                  No runs yet
                </p>
              ) : (
                runs.map((run) => (
                  <div
                    key={run.id}
                    className="flex items-center justify-between p-3 bg-mc-bg rounded-lg border border-mc-border/50"
                  >
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${
                        run.status === 'success' ? 'bg-mc-accent-green' : 'bg-mc-accent-red'
                      }`} />
                      <span className="text-sm">
                        {run.status === 'success' ? 'Success' : 'Failed'}
                      </span>
                      {run.error_message && (
                        <span className="text-xs text-mc-accent-red">{run.error_message}</span>
                      )}
                    </div>
                    <span className="text-xs text-mc-text-secondary">
                      {new Date(run.fired_at).toLocaleString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-4 border-t border-mc-border">
          <div>
            {schedule && (
              <button
                onClick={handleDelete}
                className="flex items-center gap-1.5 px-3 py-1.5 text-mc-accent-red hover:bg-mc-accent-red/10 rounded text-sm"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-1.5 text-sm text-mc-text-secondary hover:text-mc-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="schedule-form"
              disabled={isSubmitting}
              className="flex items-center gap-2 px-4 py-1.5 bg-mc-accent text-mc-bg rounded text-sm font-medium hover:bg-mc-accent/90 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {isSubmitting ? 'Saving...' : schedule ? 'Save' : 'Create'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
