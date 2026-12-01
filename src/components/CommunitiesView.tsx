import React, { useEffect, useState } from 'react';
import { Hash, Lock, Plus, Shield, Users, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { CommunityMemberRecord, CommunityRecord } from '../lib/types';

interface CommunitiesViewProps {
  onOpenChannel: (channelId: string) => Promise<void>;
}

export const CommunitiesView: React.FC<CommunitiesViewProps> = ({ onOpenChannel }) => {
  const [communities, setCommunities] = useState<CommunityRecord[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rules, setRules] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [search, setSearch] = useState('');

  const [addingChannelTo, setAddingChannelTo] = useState<string | null>(null);
  const [channelTitle, setChannelTitle] = useState('');
  const [channelDesc, setChannelDesc] = useState('');
  const [membersModal, setMembersModal] = useState<{ communityName: string; members: CommunityMemberRecord[] } | null>(null);

  const loadCommunities = async () => {
    const res = await apiFetch<{ communities: CommunityRecord[] }>('/api/communities');
    setCommunities(res.communities);
  };

  useEffect(() => {
    loadCommunities();
  }, []);

  const createCommunity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await apiFetch('/api/communities', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim(), description, rules, is_public: isPublic }),
    });
    setName('');
    setDescription('');
    setRules('');
    setShowCreate(false);
    await loadCommunities();
  };

  const createChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addingChannelTo || !channelTitle.trim()) return;
    await apiFetch(`/api/communities/${addingChannelTo}/channels`, {
      method: 'POST',
      body: JSON.stringify({ title: channelTitle.trim(), description: channelDesc.trim() }),
    });
    setAddingChannelTo(null);
    setChannelTitle('');
    setChannelDesc('');
    await loadCommunities();
  };

  const openMembers = async (comm: CommunityRecord) => {
    const res = await apiFetch<{ members: CommunityMemberRecord[] }>(`/api/communities/${comm.id}/members`);
    setMembersModal({ communityName: comm.name, members: res.members });
  };

  const filtered = communities.filter(
    (c) => !search.trim() || c.name.toLowerCase().includes(search.toLowerCase()) || c.description.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-white dark:bg-slate-900">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold">Communities & Channels</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Multi-channel guilds with announcement feeds, discussion rooms, member directories, and role-based moderation.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((s) => !s)}
            className="min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Create Community</span>
          </button>
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Discover public communities..."
          className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm"
        />

        {showCreate && (
          <form onSubmit={createCommunity} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
            <h2 className="font-display text-base font-semibold">New Community</h2>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Community name"
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              required
            />
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Community mission or topic"
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
            <textarea
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              placeholder="Community rules..."
              rows={2}
              className="w-full p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
              <span>Public community (discoverable by all users)</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white">
                Create Community
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-6">
          {filtered.map((comm) => (
            <article key={comm.id} className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
              {comm.banner_url && (
                <div className="h-40 w-full overflow-hidden bg-slate-900">
                  <img src={comm.banner_url} alt={comm.name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                </div>
              )}
              <div className="p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-xl font-bold">{comm.name}</h2>
                      {!comm.is_public && <Lock className="w-4 h-4 text-slate-500" />}
                    </div>
                    <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">{comm.description}</p>
                    <div className="text-xs text-slate-500 font-mono mt-2 flex items-center gap-3">
                      <button type="button" onClick={() => openMembers(comm)} className="inline-flex items-center gap-1 hover:text-blue-600 underline">
                        <Users className="w-3.5 h-3.5" /> {comm.member_count} members
                      </button>
                      <span>{comm.is_public ? 'Public' : 'Private'}</span>
                      <span>{comm.channels.length} channels</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {(comm.my_role === 'owner' || comm.my_role === 'admin') && (
                      <button
                        type="button"
                        onClick={() => setAddingChannelTo(addingChannelTo === comm.id ? null : comm.id)}
                        className="min-h-[40px] px-3 border border-slate-200 dark:border-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5 text-blue-600" />
                        <span>Add Channel</span>
                      </button>
                    )}
                    {!comm.is_member && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/communities/${comm.id}/join`, { method: 'POST' });
                          await loadCommunities();
                        }}
                        className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl"
                      >
                        Join Community
                      </button>
                    )}
                  </div>
                </div>

                {addingChannelTo === comm.id && (
                  <form onSubmit={createChannel} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-2">
                    <input
                      value={channelTitle}
                      onChange={(e) => setChannelTitle(e.target.value)}
                      placeholder="Channel title (e.g. Releases)"
                      className="flex-1 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      required
                    />
                    <input
                      value={channelDesc}
                      onChange={(e) => setChannelDesc(e.target.value)}
                      placeholder="Topic description"
                      className="flex-1 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                    <button type="submit" className="min-h-[38px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-lg">
                      Create Channel
                    </button>
                  </form>
                )}

                {comm.rules && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">
                    <div className="font-semibold text-slate-800 dark:text-slate-200 mb-1 flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5 text-blue-600" /> Community Rules
                    </div>
                    {comm.rules}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-500">Channels</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {comm.channels.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => onOpenChannel(ch.id)}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-500 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <Hash className="w-4 h-4 text-blue-600 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{ch.title}</div>
                          <div className="text-xs text-slate-500 truncate">{ch.description}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>

      {membersModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">{membersModal.communityName} · Members</h2>
              <button type="button" onClick={() => setMembersModal(null)} aria-label="Close members list">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {membersModal.members.map((m) => (
                <div key={m.user_id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold">{m.display_name}</div>
                    <div className="font-mono text-slate-500">@{m.username || 'member'} · {m.presence_status}</div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono uppercase">{m.role}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

