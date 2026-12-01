import React, { useEffect, useState } from 'react';
import { Eye, Heart, MessageCircle, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { SocialPostRecord, StatusUpdateRecord, UserProfile } from '../lib/types';

interface SocialAndStatusViewProps {
  currentUser: UserProfile;
}

const BG_SWATCHES = ['#1e3a8a', '#0f172a', '#065f46', '#7c2d12', '#4c1d95'];

export const SocialAndStatusView: React.FC<SocialAndStatusViewProps> = ({ currentUser }) => {
  const [tab, setTab] = useState<'feed' | 'status'>('feed');
  const [statuses, setStatuses] = useState<StatusUpdateRecord[]>([]);
  const [posts, setPosts] = useState<SocialPostRecord[]>([]);
  const [activeStatus, setActiveStatus] = useState<StatusUpdateRecord | null>(null);
  const [newStatusText, setNewStatusText] = useState('');
  const [newStatusColor, setNewStatusColor] = useState(BG_SWATCHES[0]);
  const [newStatusLocation, setNewStatusLocation] = useState('');
  const [newPostBody, setNewPostBody] = useState('');
  const [newPostPrivacy, setNewPostPrivacy] = useState<'public' | 'contacts'>('public');
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});
  const [hashtagFilter, setHashtagFilter] = useState('');

  const loadAll = async () => {
    const [stRes, postRes] = await Promise.all([
      apiFetch<{ statuses: StatusUpdateRecord[] }>('/api/statuses'),
      apiFetch<{ posts: SocialPostRecord[] }>('/api/social/posts'),
    ]);
    setStatuses(stRes.statuses);
    setPosts(postRes.posts);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const createStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStatusText.trim()) return;
    await apiFetch('/api/statuses', {
      method: 'POST',
      body: JSON.stringify({
        content: newStatusText.trim(),
        bg_color: newStatusColor,
        location_tag: newStatusLocation.trim() || null,
      }),
    });
    setNewStatusText('');
    setNewStatusLocation('');
    await loadAll();
  };

  const createPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPostBody.trim()) return;
    await apiFetch('/api/social/posts', {
      method: 'POST',
      body: JSON.stringify({ body: newPostBody.trim(), privacy: newPostPrivacy }),
    });
    setNewPostBody('');
    await loadAll();
  };

  const filteredPosts = posts.filter(
    (p) => !hashtagFilter || p.hashtags.includes(hashtagFilter.toLowerCase()) || p.body.toLowerCase().includes(hashtagFilter.toLowerCase())
  );

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-white dark:bg-slate-900">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold">Status & Social Feed</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              24-hour status stories, community updates, hashtags, reactions, and threaded comments.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setTab('feed')}
              className={`px-4 py-1.5 text-xs font-semibold rounded-lg ${
                tab === 'feed' ? 'bg-white dark:bg-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              Social Feed
            </button>
            <button
              type="button"
              onClick={() => setTab('status')}
              className={`px-4 py-1.5 text-xs font-semibold rounded-lg ${
                tab === 'status' ? 'bg-white dark:bg-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              24h Statuses ({statuses.length})
            </button>
          </div>
        </div>

        {/* Status Stories Strip */}
        <div className="flex items-center gap-3 overflow-x-auto pb-2">
          {statuses.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={async () => {
                setActiveStatus(st);
                await apiFetch(`/api/statuses/${st.id}/view`, { method: 'POST', body: JSON.stringify({}) });
                loadAll();
              }}
              style={{ backgroundColor: st.bg_color }}
              className="w-36 h-44 rounded-2xl p-3 text-left text-white flex flex-col justify-between shrink-0 border border-black/10"
            >
              <div className="text-[11px] font-medium truncate opacity-90">{st.author_name}</div>
              <div className="text-xs font-semibold line-clamp-4">{st.content}</div>
              <div className="text-[10px] font-mono opacity-80 flex items-center gap-1">
                <Eye className="w-3 h-3" /> {st.view_count}
              </div>
            </button>
          ))}
        </div>

        {tab === 'status' ? (
          <div className="space-y-6">
            <form onSubmit={createStatus} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-4">
              <h2 className="font-display text-base font-bold">Publish 24-Hour Status</h2>
              <textarea
                rows={3}
                value={newStatusText}
                onChange={(e) => setNewStatusText(e.target.value)}
                placeholder="Share a quick 24-hour update with contacts..."
                className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                required
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  {BG_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewStatusColor(c)}
                      aria-label={`Status background ${c}`}
                      style={{ backgroundColor: c }}
                      className={`w-7 h-7 rounded-full border-2 ${newStatusColor === c ? 'border-blue-500 scale-110' : 'border-white'}`}
                    />
                  ))}
                  <input
                    value={newStatusLocation}
                    onChange={(e) => setNewStatusLocation(e.target.value)}
                    placeholder="Location tag (optional)"
                    className="ml-2 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                </div>
                <button type="submit" className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5">
                  <Plus className="w-4 h-4" /> Publish Status
                </button>
              </div>
            </form>

            {activeStatus && (
              <div className="p-6 rounded-2xl text-white space-y-3" style={{ backgroundColor: activeStatus.bg_color }}>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm">{activeStatus.author_name}</span>
                  <div className="flex items-center gap-2 text-xs">
                    {activeStatus.location_tag && <span>{activeStatus.location_tag}</span>}
                    {activeStatus.user_id === currentUser.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/statuses/${activeStatus.id}`, { method: 'DELETE' });
                          setActiveStatus(null);
                          loadAll();
                        }}
                        aria-label="Delete status"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-lg font-display font-semibold">{activeStatus.content}</p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs opacity-90 font-mono">
                  <span>
                    {activeStatus.view_count} views · Expires {new Date(activeStatus.expires_at).toLocaleString()}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {['🔥', '❤️', '👏', '🎉'].map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/statuses/${activeStatus.id}/view`, {
                            method: 'POST',
                            body: JSON.stringify({ reaction: em }),
                          });
                          loadAll();
                        }}
                        className="px-2 py-1 rounded bg-white/15 hover:bg-white/25"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <form onSubmit={createPost} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
              <textarea
                rows={3}
                value={newPostBody}
                onChange={(e) => setNewPostBody(e.target.value)}
                placeholder="Share an update to your social feed (supports #hashtags)..."
                className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                required
              />
              <div className="flex flex-wrap justify-between items-center gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <select
                    aria-label="Post audience privacy"
                    value={newPostPrivacy}
                    onChange={(e) => setNewPostPrivacy(e.target.value as 'public' | 'contacts')}
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="public">Public Feed</option>
                    <option value="contacts">Contacts Only</option>
                  </select>
                  <span className="text-slate-500">Hashtags auto-indexed</span>
                </div>
                <button type="submit" className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5">
                  <Send className="w-3.5 h-3.5" /> Post Update
                </button>
              </div>
            </form>

            {hashtagFilter && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-blue-50 dark:bg-blue-950/30 text-xs">
                <span>
                  Filtering by <strong className="font-mono">{hashtagFilter}</strong>
                </span>
                <button type="button" onClick={() => setHashtagFilter('')} className="text-blue-600 font-semibold">
                  Clear Filter
                </button>
              </div>
            )}

            <div className="space-y-4">
              {filteredPosts.map((post) => (
                <article key={post.id} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0">
                        {post.author_avatar && (
                          <img src={post.author_avatar} alt={post.author_name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        )}
                      </div>
                      <div>
                        <div className="font-semibold text-sm">{post.author_name}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {post.author_username ? `@${post.author_username} · ` : ''}
                          {post.privacy === 'contacts' ? 'Contacts · ' : ''}
                          {new Date(post.created_at).toLocaleString()}
                        </div>
                      </div>
                    </div>
                    {post.author_id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/social/follow/${post.author_id}`, { method: 'POST' });
                          loadAll();
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          post.is_following_author
                            ? 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            : 'bg-blue-600 text-white'
                        }`}
                      >
                        {post.is_following_author ? 'Following' : 'Follow'}
                        {typeof post.author_followers_count === 'number' ? ` (${post.author_followers_count})` : ''}
                      </button>
                    )}
                  </div>

                  <p className="text-sm leading-relaxed">{post.body}</p>

                  {post.media_url && (
                    <img
                      src={post.media_url}
                      alt="Post attachment"
                      referrerPolicy="no-referrer"
                      className="w-full max-h-72 object-cover rounded-xl border border-slate-200 dark:border-slate-800"
                    />
                  )}

                  {post.hashtags.length > 0 && (
                    <div className="flex flex-wrap gap-3 text-xs font-mono text-blue-600 dark:text-blue-400">
                      {post.hashtags.map((tag) => (
                        <button key={tag} type="button" onClick={() => setHashtagFilter(tag)} className="hover:underline">
                          {tag}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-4 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/social/posts/${post.id}/like`, { method: 'POST' });
                        loadAll();
                      }}
                      className={`inline-flex items-center gap-1.5 font-medium ${post.liked_by_me ? 'text-red-600' : 'text-slate-600 dark:text-slate-400'}`}
                    >
                      <Heart className="w-4 h-4" />
                      <span className="font-mono tabular-nums">{post.likes_count}</span>
                    </button>
                    <span className="inline-flex items-center gap-1.5 text-slate-500">
                      <MessageCircle className="w-4 h-4" />
                      <span className="font-mono tabular-nums">{post.comments_count}</span>
                    </span>
                  </div>

                  {post.comments.length > 0 && (
                    <div className="space-y-2 pl-4 border-l border-slate-200 dark:border-slate-800">
                      {post.comments.map((c) => (
                        <div key={c.id} className="text-xs">
                          <span className="font-semibold">{c.author_name}: </span>
                          <span className="text-slate-600 dark:text-slate-300">{c.body}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const txt = commentInputs[post.id] || '';
                      if (!txt.trim()) return;
                      await apiFetch(`/api/social/posts/${post.id}/comment`, {
                        method: 'POST',
                        body: JSON.stringify({ body: txt.trim() }),
                      });
                      setCommentInputs((p) => ({ ...p, [post.id]: '' }));
                      loadAll();
                    }}
                    className="flex gap-2"
                  >
                    <input
                      value={commentInputs[post.id] || ''}
                      onChange={(e) => setCommentInputs((p) => ({ ...p, [post.id]: e.target.value }))}
                      placeholder="Write a comment..."
                      className="flex-1 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    />
                    <button type="submit" className="px-3 min-h-[36px] rounded-lg bg-slate-900 dark:bg-blue-600 text-white text-xs font-medium">
                      Reply
                    </button>
                  </form>
                </article>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
