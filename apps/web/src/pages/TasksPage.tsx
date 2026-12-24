import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Circle, ListChecks, Plus } from 'lucide-react';
import { api, ApiError, type CrmTaskItem } from '../lib/api';
import { describeDue, type DueState } from '../lib/dates';
import { cn } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Segmented,
  SkeletonRows,
  TextLink,
} from '../components/ui';

interface TasksPageProps {
  onOpenAccount: (accountId: string) => void;
  onDataChanged?: () => void;
}

type TaskFilter = 'open' | 'done' | 'all';

const FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'done', label: 'Done' },
  { id: 'all', label: 'All' },
] as const;

const DUE_TONES: Record<DueState, string> = {
  overdue: 'font-medium text-rose-300',
  today: 'font-medium text-amber-300',
  soon: 'text-amber-300',
  later: 'text-zinc-400',
};

const EMPTY_COPY: Record<TaskFilter, { title: string; body: string }> = {
  open: { title: 'Nothing left to do', body: 'Add a follow-up above, or let a trigger create one for you.' },
  done: { title: 'No completed tasks yet', body: 'Tasks you tick off are kept here.' },
  all: { title: 'No tasks yet', body: 'Add a follow-up above to get started.' },
};

export function TasksPage({ onOpenAccount, onDataChanged }: TasksPageProps) {
  const [filter, setFilter] = useState<TaskFilter>('open');
  const [tasks, setTasks] = useState<CrmTaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const requestRef = useRef(0);

  const loadTasks = useCallback(async () => {
    const request = ++requestRef.current;
    setError(null);
    try {
      const res = await api.listCrmTasks(filter === 'all' ? undefined : filter);
      if (request === requestRef.current) setTasks(res.data.items);
    } catch (err) {
      if (request !== requestRef.current) return;
      setTasks((prev) => prev ?? []);
      setError(err instanceof ApiError ? err.message : 'Failed to load tasks');
    }
  }, [filter]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  function changeFilter(next: TaskFilter) {
    if (next === filter) return;
    setTasks(null);
    setFilter(next);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setError(null);
    setAdding(true);
    try {
      await api.createCrmTask({
        title: title.trim(),
        due_date: dueDate || null,
      });
      setTitle('');
      setDueDate('');
      onDataChanged?.();
      await loadTasks();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create task');
    } finally {
      setAdding(false);
    }
  }

  function setStatus(id: string, status: CrmTaskItem['status']) {
    setTasks((prev) => prev?.map((t) => (t.id === id ? { ...t, status } : t)) ?? prev);
  }

  function setLeavingFlag(id: string, on: boolean) {
    setLeaving((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** Ticks at once; puts the task back if the save fails. */
  async function handleToggle(task: CrmTaskItem) {
    const next = task.status === 'open' ? 'done' : 'open';
    setError(null);
    setStatus(task.id, next);
    try {
      await api.updateCrmTask(task.id, next);
      onDataChanged?.();
      if (filter !== 'all') {
        await new Promise((resolve) => window.setTimeout(resolve, 320));
        setLeavingFlag(task.id, true);
        await new Promise((resolve) => window.setTimeout(resolve, 160));
        setTasks((prev) => prev?.filter((t) => t.id !== task.id || t.status === filter) ?? prev);
        setLeavingFlag(task.id, false);
      }
    } catch (err) {
      setStatus(task.id, task.status);
      setError(err instanceof ApiError ? err.message : 'Failed to update task');
    }
  }

  const now = new Date();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Tasks"
        subtitle="Follow-ups and operational tasks for your company and territory."
        actions={
          <Segmented kind="filter" ariaLabel="Filter tasks" value={filter} onChange={changeFilter} options={FILTERS} />
        }
      />

      <Card className="p-5">
        <form onSubmit={(e) => void handleCreate(e)} className="flex flex-wrap items-end gap-3">
          <Field label="Task" className="min-w-full flex-1 sm:min-w-64">
            <Input
              placeholder="e.g. Call accounts payable"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </Field>
          <Field label="Due (optional)" className="flex-1 sm:w-44 sm:flex-none">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Button type="submit" loading={adding}>
            <Plus className="h-4 w-4" />
            Add task
          </Button>
        </form>
      </Card>

      {error && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      <Card className="overflow-hidden">
        {tasks === null ? (
          <SkeletonRows rows={4} />
        ) : tasks.length === 0 ? (
          <EmptyState icon={ListChecks} title={EMPTY_COPY[filter].title}>
            {EMPTY_COPY[filter].body}
          </EmptyState>
        ) : (
          <ul key={filter} className="yastr-stagger divide-y divide-white/[0.06]">
            {tasks.map((task) => {
              const done = task.status === 'done';
              const due = task.due_date ? describeDue(task.due_date, now) : null;
              return (
                <li
                  key={task.id}
                  className={cn(
                    'flex items-start gap-3 px-5 py-3.5 text-xs transition-colors hover:bg-white/[0.03]',
                    leaving.has(task.id) && 'yastr-leaving',
                  )}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={done}
                    aria-label={`Mark "${task.title}" as ${done ? 'open' : 'done'}`}
                    onClick={() => void handleToggle(task)}
                    className="yastr-focus -m-2 shrink-0 rounded-full p-2 text-zinc-500 transition-colors hover:text-white cursor-pointer"
                  >
                    {done ? (
                      <CheckCircle2 className="yastr-pop h-[18px] w-[18px] text-emerald-400" />
                    ) : (
                      <Circle className="h-[18px] w-[18px]" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div
                      className={cn(
                        'text-sm font-medium leading-snug transition-colors',
                        done ? 'text-zinc-500 line-through' : 'text-white',
                      )}
                    >
                      {task.title}
                    </div>
                    {(task.customer_id || due) && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        {task.customer_id && (
                          <TextLink onClick={() => onOpenAccount(task.customer_id!)}>
                            {task.customer_name ?? task.customer_id}
                          </TextLink>
                        )}
                        {due && task.due_date && (
                          <time dateTime={task.due_date} className={done ? 'text-zinc-500' : DUE_TONES[due.state]}>
                            {done ? `Due ${task.due_date}` : due.label}
                          </time>
                        )}
                      </div>
                    )}
                  </div>
                  <Badge variant="muted" className="font-mono">
                    {task.assigned_rep_code}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
