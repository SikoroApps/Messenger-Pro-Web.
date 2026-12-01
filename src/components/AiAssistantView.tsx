import React, { useState } from 'react';
import { Bot, CheckCircle2, Languages, ListTodo, Send, ShieldAlert, Sparkles } from 'lucide-react';
import { apiFetch } from '../lib/api';

type AiMode = 'chat' | 'draft' | 'rewrite' | 'grammar' | 'translate' | 'summarize' | 'accessibility';

export const AiAssistantView: React.FC = () => {
  const [mode, setMode] = useState<AiMode>('chat');
  const [input, setInput] = useState('');
  const [targetLanguage, setTargetLanguage] = useState('Spanish');
  const [tone, setTone] = useState('concise and professional');
  const [output, setOutput] = useState('');
  const [extractedTasks, setExtractedTasks] = useState<Array<{ title: string; dueHint: string }>>([]);
  const [moderation, setModeration] = useState<{ flagged: boolean; category: string; confidence: number; rationale: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    setLoading(true);
    setError(null);
    setOutput('');
    setExtractedTasks([]);
    setModeration(null);
    try {
      const res = await apiFetch<{ text: string; model: string }>('/api/ai/task', {
        method: 'POST',
        body: JSON.stringify({ mode, input: input.trim(), targetLanguage, tone }),
      });
      setOutput(res.text);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const runExtractTasks = async () => {
    if (!input.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ tasks: Array<{ title: string; dueHint: string }> }>('/api/ai/extract-tasks', {
        method: 'POST',
        body: JSON.stringify({ messages: input.split('\n').filter(Boolean) }),
      });
      setExtractedTasks(res.tasks);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const runModerationCheck = async () => {
    if (!input.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ flagged: boolean; category: string; confidence: number; rationale: string }>('/api/ai/moderate', {
        method: 'POST',
        body: JSON.stringify({ text: input.trim() }),
      });
      setModeration(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-white dark:bg-slate-900">
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Bot className="w-6 h-6 text-blue-600" />
            <span>AI Communication Assistant</span>
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Server-side Gemini integration for drafting, grammar correction, translation, conversation summarization, task extraction, and spam detection.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'chat', label: 'Assistant Chat' },
            { id: 'draft', label: 'Draft Message' },
            { id: 'rewrite', label: 'Rewrite Tone' },
            { id: 'grammar', label: 'Fix Grammar' },
            { id: 'translate', label: 'Translate' },
            { id: 'summarize', label: 'Summarize Thread' },
            { id: 'accessibility', label: 'Alt Description' },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id as AiMode)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                mode === m.id
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <form onSubmit={runTask} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-4">
          {mode === 'translate' && (
            <div className="flex items-center gap-2 text-xs">
              <Languages className="w-4 h-4 text-blue-600" />
              <label htmlFor="ai-lang" className="font-medium">Target Language:</label>
              <select
                id="ai-lang"
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option>Spanish</option>
                <option>French</option>
                <option>German</option>
                <option>Japanese</option>
                <option>Arabic</option>
                <option>Hindi</option>
              </select>
            </div>
          )}

          {(mode === 'draft' || mode === 'rewrite') && (
            <div className="flex items-center gap-2 text-xs">
              <Sparkles className="w-4 h-4 text-blue-600" />
              <label htmlFor="ai-tone" className="font-medium">Tone:</label>
              <input
                id="ai-tone"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          )}

          <textarea
            rows={5}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste a conversation transcript, message draft, or prompt..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            required
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={loading}
              className="min-h-[42px] px-5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{loading ? 'Processing...' : 'Run AI Task'}</span>
            </button>
            <button
              type="button"
              onClick={runExtractTasks}
              disabled={loading}
              className="min-h-[42px] px-4 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium rounded-xl inline-flex items-center gap-2"
            >
              <ListTodo className="w-3.5 h-3.5 text-blue-600" />
              <span>Extract Tasks</span>
            </button>
            <button
              type="button"
              onClick={runModerationCheck}
              disabled={loading}
              className="min-h-[42px] px-4 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium rounded-xl inline-flex items-center gap-2"
            >
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
              <span>Spam / Moderation Scan</span>
            </button>
          </div>
        </form>

        {error && (
          <div role="alert" className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {output && (
          <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>AI Result</span>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(output)}
                className="text-blue-600 font-medium"
              >
                Copy Output
              </button>
            </div>
            <div className="text-sm whitespace-pre-wrap leading-relaxed">{output}</div>
          </div>
        )}

        {extractedTasks.length > 0 && (
          <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="font-display text-sm font-bold">Extracted Action Items</h2>
            {extractedTasks.map((t, idx) => (
              <div key={idx} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs">
                <div>
                  <div className="font-semibold">{t.title}</div>
                  <div className="text-slate-500">{t.dueHint}</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/tasks', { method: 'POST', body: JSON.stringify({ title: t.title }) });
                  }}
                  className="px-3 py-1.5 bg-blue-600 text-white rounded-lg font-medium inline-flex items-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Save Task
                </button>
              </div>
            ))}
          </div>
        )}

        {moderation && (
          <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1 text-xs">
            <div className="font-semibold text-sm">
              Moderation Result: {moderation.flagged ? `Flagged (${moderation.category})` : 'Clean'}
            </div>
            <p className="text-slate-600 dark:text-slate-400">{moderation.rationale}</p>
          </div>
        )}
      </div>
    </div>
  );
};
