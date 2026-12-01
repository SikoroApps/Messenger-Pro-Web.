import React, { useEffect, useState } from 'react';
import { Bookmark, Calendar, CheckSquare, Clock, Download, FileText, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { generateCalendarIcs } from '../lib/crypto';
import type { CalendarEventRecord, MessageRecord, NoteRecord, TaskRecord } from '../lib/types';

export const ProductivityView: React.FC = () => {
  const [tab, setTab] = useState<'tasks' | 'saved' | 'notes' | 'calendar' | 'scheduled'>('tasks');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [events, setEvents] = useState<CalendarEventRecord[]>([]);
  const [starred, setStarred] = useState<MessageRecord[]>([]);
  const [scheduled, setScheduled] = useState<MessageRecord[]>([]);

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDue, setNewTaskDue] = useState('');
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteContent, setNewNoteContent] = useState('');
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventDate, setNewEventDate] = useState('');

  const loadAll = async () => {
    const [t, n, e, st, sc] = await Promise.all([
      apiFetch<{ tasks: TaskRecord[] }>('/api/tasks'),
      apiFetch<{ notes: NoteRecord[] }>('/api/notes'),
      apiFetch<{ events: CalendarEventRecord[] }>('/api/events'),
      apiFetch<{ messages: MessageRecord[] }>('/api/messages/starred'),
      apiFetch<{ messages: MessageRecord[] }>('/api/messages/scheduled'),
    ]);
    setTasks(t.tasks);
    setNotes(n.notes);
    setEvents(e.events);
    setStarred(st.messages);
    setScheduled(sc.messages);
  };

  useEffect(() => {
    loadAll();
  }, []);

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-white dark:bg-slate-900">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold">Productivity Hub</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Tasks & deadlines, personal notes, saved messages, calendar events, and scheduled dispatches.
            </p>
          </div>
          <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            {[
              { id: 'tasks', label: 'Tasks', icon: CheckSquare },
              { id: 'saved', label: 'Saved', icon: Bookmark },
              { id: 'notes', label: 'Notes', icon: FileText },
              { id: 'calendar', label: 'Calendar', icon: Calendar },
              { id: 'scheduled', label: 'Scheduled', icon: Clock },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as typeof tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap ${
                    tab === item.id ? 'bg-white dark:bg-slate-900 shadow-sm' : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {tab === 'tasks' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newTaskTitle.trim()) return;
                await apiFetch('/api/tasks', {
                  method: 'POST',
                  body: JSON.stringify({ title: newTaskTitle.trim(), due_at: newTaskDue || null }),
                });
                setNewTaskTitle('');
                setNewTaskDue('');
                loadAll();
              }}
              className="flex flex-col sm:flex-row gap-2 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
            >
              <input
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="New task or follow-up reminder..."
                className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                required
              />
              <input
                type="datetime-local"
                value={newTaskDue}
                onChange={(e) => setNewTaskDue(e.target.value)}
                className="min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <button type="submit" className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5">
                <Plus className="w-4 h-4" /> Add Task
              </button>
            </form>

            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
              {tasks.map((task) => (
                <div key={task.id} className="p-4 flex items-center justify-between gap-4">
                  <label className="flex items-start gap-3 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={task.completed}
                      onChange={async (e) => {
                        await apiFetch(`/api/tasks/${task.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ completed: e.target.checked }),
                        });
                        loadAll();
                      }}
                      className="mt-1"
                    />
                    <div>
                      <div className={`text-sm font-medium ${task.completed ? 'line-through text-slate-400' : ''}`}>{task.title}</div>
                      {task.due_at && (
                        <div className="text-xs font-mono text-slate-500 mt-0.5">Due: {new Date(task.due_at).toLocaleString()}</div>
                      )}
                    </div>
                  </label>
                  <button
                    type="button"
                    aria-label={`Delete task ${task.title}`}
                    onClick={async () => {
                      await apiFetch(`/api/tasks/${task.id}`, { method: 'DELETE' });
                      loadAll();
                    }}
                    className="p-2 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'saved' && (
          <div className="space-y-3">
            {starred.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 border border-slate-200 dark:border-slate-800 rounded-2xl">
                Star or pin messages inside any chat to collect them here.
              </div>
            ) : (
              starred.map((m) => (
                <div key={m.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="text-xs font-semibold text-blue-600">{m.sender_name} · {new Date(m.created_at).toLocaleString()}</div>
                  <div className="text-sm">{m.body}</div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'notes' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newNoteTitle.trim()) return;
                await apiFetch('/api/notes', {
                  method: 'POST',
                  body: JSON.stringify({ title: newNoteTitle.trim(), content: newNoteContent }),
                });
                setNewNoteTitle('');
                setNewNoteContent('');
                loadAll();
              }}
              className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3"
            >
              <input
                value={newNoteTitle}
                onChange={(e) => setNewNoteTitle(e.target.value)}
                placeholder="Note title..."
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                required
              />
              <textarea
                rows={3}
                value={newNoteContent}
                onChange={(e) => setNewNoteContent(e.target.value)}
                placeholder="Write private notes..."
                className="w-full p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <button type="submit" className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-lg">
                Save Note
              </button>
            </form>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {notes.map((note) => (
                <div key={note.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-sm">{note.title}</h3>
                    <button
                      type="button"
                      aria-label={`Delete note ${note.title}`}
                      onClick={async () => {
                        await apiFetch(`/api/notes/${note.id}`, { method: 'DELETE' });
                        loadAll();
                      }}
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">{note.content}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'calendar' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newEventTitle.trim() || !newEventDate) return;
                await apiFetch('/api/events', {
                  method: 'POST',
                  body: JSON.stringify({ title: newEventTitle.trim(), starts_at: new Date(newEventDate).toISOString() }),
                });
                setNewEventTitle('');
                setNewEventDate('');
                loadAll();
              }}
              className="flex flex-col sm:flex-row gap-2 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
            >
              <input
                value={newEventTitle}
                onChange={(e) => setNewEventTitle(e.target.value)}
                placeholder="Schedule meeting or event..."
                className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                required
              />
              <input
                type="datetime-local"
                value={newEventDate}
                onChange={(e) => setNewEventDate(e.target.value)}
                className="min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                required
              />
              <button type="submit" className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-lg">
                Create Event
              </button>
            </form>
            <div className="space-y-3">
              {events.map((ev) => (
                <div key={ev.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-sm">{ev.title}</div>
                    <div className="text-xs font-mono text-slate-500 mt-0.5">
                      {new Date(ev.starts_at).toLocaleString()} · {ev.meeting_link}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const ics = generateCalendarIcs(ev);
                      const blob = new Blob([ics], { type: 'text/calendar' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${ev.title.replace(/\s+/g, '_')}.ics`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                  >
                    <Download className="w-3.5 h-3.5 text-blue-600" />
                    <span>Export .ics</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'scheduled' && (
          <div className="space-y-3">
            {scheduled.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 border border-slate-200 dark:border-slate-800 rounded-2xl">
                No scheduled messages pending. Use the clock icon in any chat composer to schedule a message.
              </div>
            ) : (
              scheduled.map((m) => (
                <div key={m.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm">{m.body}</div>
                    <div className="text-xs font-mono text-slate-500 mt-1">
                      Scheduled for: {m.scheduled_for ? new Date(m.scheduled_for).toLocaleString() : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/messages/scheduled/${m.id}`, { method: 'DELETE' });
                      loadAll();
                    }}
                    className="px-3 py-1.5 text-xs text-red-600 border border-red-200 rounded-lg"
                  >
                    Cancel Send
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
