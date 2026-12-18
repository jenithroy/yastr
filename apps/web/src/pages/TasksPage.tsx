import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Circle, Plus } from 'lucide-react';
import { api, ApiError, type CrmTaskItem } from '../lib/api';
import { Badge, Button, Card, Input } from '../components/ui';

interface TasksPageProps {
  onOpenAccount: (accountId: string) => void;
}

export function TasksPage({ onOpenAccount }: TasksPageProps) {
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('open');
  const [tasks, setTasks] = useState<CrmTaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listCrmTasks(filter === 'all' ? undefined : filter);
      setTasks(res.data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tasks');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setError(null);
    try {
      await api.createCrmTask({
        title: title.trim(),
        due_date: dueDate || null,
      });
      setTitle('');
      setDueDate('');
      await loadTasks();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create task');
    }
  }

  async function handleToggle(task: CrmTaskItem) {
    try {
      await api.updateCrmTask(task.id, task.status === 'open' ? 'done' : 'open');
      await loadTasks();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update task');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Tasks</h1>
          <p className="text-xs text-slate-500">
            Follow-ups and operational tasks scoped to your company and territory.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-white p-1">
          {(['open', 'done', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded px-3 py-1 text-xs font-medium capitalize transition cursor-pointer ${
                filter === tab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <Card className="p-4">
        <form onSubmit={(e) => void handleCreate(e)} className="flex flex-wrap items-center gap-2">
          <Input
            className="flex-1 min-w-[220px]"
            placeholder="Add a follow-up task (e.g. Call Oakwood accounts payable)..."
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <Input
            type="date"
            className="w-40"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
          <Button type="submit" size="sm">
            <Plus className="h-3.5 w-3.5" />
            Add Task
          </Button>
        </form>
      </Card>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <Card className="divide-y divide-slate-100">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading tasks...</div>
        ) : tasks.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No tasks in this view.</div>
        ) : (
          tasks.map((task) => (
            <div key={task.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => void handleToggle(task)}
                  className="shrink-0 cursor-pointer text-slate-400 hover:text-slate-900"
                  aria-label="Toggle task completion"
                >
                  {task.status === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Circle className="h-4 w-4" />
                  )}
                </button>
                <div className="min-w-0">
                  <div
                    className={`font-medium ${
                      task.status === 'done' ? 'line-through text-slate-400' : 'text-slate-900'
                    }`}
                  >
                    {task.title}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
                    {task.customer_id && (
                      <button
                        type="button"
                        onClick={() => onOpenAccount(task.customer_id!)}
                        className="font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 cursor-pointer"
                      >
                        {task.customer_name ?? task.customer_id}
                      </button>
                    )}
                    {task.due_date && <span>Due {task.due_date}</span>}
                  </div>
                </div>
              </div>
              <Badge variant="muted">{task.assigned_rep_code}</Badge>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
