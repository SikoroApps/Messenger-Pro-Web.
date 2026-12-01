import React, { useMemo, useRef, useState } from 'react';
import { Ban, CheckCircle2, FileUp, Lock, MessageSquare, Phone, Pin, QrCode, Search, ShieldCheck, Smartphone, Star, Trash2, UserPlus, Users, Video, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeSafetyNumber } from '../lib/crypto';
import { extractNormalizedPhonesFromText, formatPhoneDisplay, hashContactPhoneClient } from '../lib/phone';
import type { ContactRecord, MatchedContactUser, UserProfile, UserSettings } from '../lib/types';

interface ContactsViewProps {
  currentUser: UserProfile;
  contacts: ContactRecord[];
  settings?: UserSettings;
  onSettingsUpdated?: (settings: UserSettings) => void;
  onRefreshContacts: () => Promise<void>;
  onOpenDirectChat: (peerUserId: string) => Promise<void>;
  onStartCall: (peerId: string, peerName: string, callType: 'voice' | 'video') => void;
}

export const ContactsView: React.FC<ContactsViewProps> = ({
  currentUser,
  contacts,
  settings,
  onSettingsUpdated,
  onRefreshContacts,
  onOpenDirectChat,
  onStartCall,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'online' | 'favorites' | 'blocked'>('all');
  const [sortBy, setSortBy] = useState<'favorites' | 'alpha' | 'recent'>('favorites');
  const [selectedContact, setSelectedContact] = useState<ContactRecord | null>(null);
  const [addQuery, setAddQuery] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [discoverResults, setDiscoverResults] = useState<Array<{ id: string; display_name: string; username: string | null; phone_e164: string }>>([]);

  // Contact discovery permission & privacy-preserving matching
  const [showPermissionModal, setShowPermissionModal] = useState(false);
  const [localPermissionGranted, setLocalPermissionGranted] = useState(Boolean(settings?.contacts_permission_granted));
  const contactsPermissionGranted = settings ? settings.contacts_permission_granted : localPermissionGranted;
  const [showDiscoveryPanel, setShowDiscoveryPanel] = useState(Boolean(settings?.contacts_permission_granted));
  const [localNumbersInput, setLocalNumbersInput] = useState('');
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [matchedUsers, setMatchedUsers] = useState<MatchedContactUser[]>([]);
  const [matchedCountInfo, setMatchedCountInfo] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const persistContactsPermission = async (granted: boolean) => {
    setLocalPermissionGranted(granted);
    try {
      const res = await apiFetch<{ settings: UserSettings }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ contacts_permission_granted: granted }),
      });
      onSettingsUpdated?.(res.settings);
    } catch {
      // Keep local state if settings update fails transiently
    }
  };

  const filtered = useMemo(() => {
    const list = contacts.filter((c) => {
      if (filter === 'blocked' && !c.is_blocked) return false;
      if (filter !== 'blocked' && c.is_blocked) return false;
      if (filter === 'online' && c.presence_status === 'offline') return false;
      if (filter === 'favorites' && !c.is_favorite) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          (c.local_alias || c.display_name).toLowerCase().includes(q) ||
          (c.username || '').toLowerCase().includes(q) ||
          c.phone_e164.includes(q)
        );
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'alpha') return (a.local_alias || a.display_name).localeCompare(b.local_alias || b.display_name);
      if (sortBy === 'recent') return b.last_login_at.localeCompare(a.last_login_at);
      if (a.is_favorite !== b.is_favorite) return a.is_favorite ? -1 : 1;
      return (a.local_alias || a.display_name).localeCompare(b.local_alias || b.display_name);
    });
  }, [contacts, filter, search, sortBy]);

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addQuery.trim()) return;
    setFeedback(null);
    try {
      await apiFetch('/api/contacts', {
        method: 'POST',
        body: JSON.stringify({ query: addQuery.trim() }),
      });
      setAddQuery('');
      setFeedback('Contact added to your directory.');
      await onRefreshContacts();
    } catch (err) {
      setFeedback((err as Error).message);
    }
  };

  const handleDiscover = async (q: string) => {
    setAddQuery(q);
    if (q.trim().length < 2) {
      setDiscoverResults([]);
      return;
    }
    try {
      const res = await apiFetch<{ users: Array<{ id: string; display_name: string; username: string | null; phone_e164: string }> }>(
        `/api/users/discover?q=${encodeURIComponent(q)}`
      );
      setDiscoverResults(res.users);
    } catch {
      setDiscoverResults([]);
    }
  };

  const runHashMatching = async (normalizedPhones: string[]) => {
    if (normalizedPhones.length === 0) {
      setFeedback('No valid international or local phone numbers were found to check.');
      return;
    }
    setMatchingBusy(true);
    setFeedback(null);
    try {
      const hashes = await Promise.all(normalizedPhones.map((p) => hashContactPhoneClient(p)));
      const res = await apiFetch<{ matches: MatchedContactUser[] }>('/api/contacts/match-hashes', {
        method: 'POST',
        body: JSON.stringify({ hashes }),
      });
      setMatchedUsers(res.matches);
      setMatchedCountInfo(
        `Checked ${normalizedPhones.length} locally hashed contact number(s); found ${res.matches.length} discoverable Messenger Pro user(s).`
      );
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleDeviceContactPicker = async () => {
    const navContacts = (navigator as Navigator & {
      contacts?: { select: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<{ tel?: string[] }>> };
    }).contacts;
    if (!navContacts?.select) {
      setFeedback('Browser Contact Picker API is unavailable on this desktop browser. Use local vCard (.vcf/.csv) import or enter numbers below.');
      return;
    }
    try {
      const picked = await navContacts.select(['name', 'tel'], { multiple: true });
      const rawNumbers = picked.flatMap((entry) => entry.tel || []).join('\n');
      const normalized = extractNormalizedPhonesFromText(rawNumbers, currentUser.country_code || '+1');
      await runHashMatching(normalized);
    } catch {
      setFeedback('Contact selection cancelled.');
    }
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const normalized = extractNormalizedPhonesFromText(text, currentUser.country_code || '+1');
    await runHashMatching(normalized);
    e.target.value = '';
  };

  const updateContact = async (contactUserId: string, patch: Partial<ContactRecord>) => {
    await apiFetch(`/api/contacts/${contactUserId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await onRefreshContacts();
    if (selectedContact?.contact_user_id === contactUserId) {
      setSelectedContact((prev) => (prev ? { ...prev, ...patch } : null));
    }
  };

  return (
    <div className="flex-1 flex h-full min-h-0 overflow-hidden bg-white dark:bg-slate-900">
      <div className="flex-1 flex flex-col min-w-0 p-6 overflow-y-auto">
        <div className="max-w-5xl w-full mx-auto space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-bold">Contacts Directory</h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Find friends privately via local phone-number hashing or add registered accounts by @username.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  if (contactsPermissionGranted) {
                    setShowDiscoveryPanel((s) => !s);
                  } else {
                    setShowPermissionModal(true);
                  }
                }}
                className="min-h-[40px] px-4 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Users className="w-4 h-4" />
                <span>Find Friends from Phone Contacts</span>
              </button>
              <div className="text-xs font-mono text-slate-500 tabular-nums">{contacts.length} contacts</div>
            </div>
          </div>

          {showDiscoveryPanel && contactsPermissionGranted && (
            <div className="p-5 rounded-2xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600" />
                    Privacy-Preserving Contact Matching
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Phone numbers are converted to SHA-256 hashes locally in your browser before matching. Unmatched numbers are discarded and never stored.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await persistContactsPermission(false);
                      setShowDiscoveryPanel(false);
                      setMatchedUsers([]);
                      setFeedback('Contact access permission revoked.');
                    }}
                    className="text-xs text-red-600 hover:underline font-medium"
                  >
                    Revoke Permission
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDiscoveryPanel(false)}
                    aria-label="Close contact discovery"
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={matchingBusy}
                  onClick={handleDeviceContactPicker}
                  className="min-h-[40px] px-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-2"
                >
                  <Smartphone className="w-4 h-4 text-blue-600" />
                  <span>Select Device Contacts</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".vcf,.csv,.txt"
                  onChange={handleFileImport}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={matchingBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-2"
                >
                  <FileUp className="w-4 h-4 text-blue-600" />
                  <span>Import Local .vcf / .csv File</span>
                </button>
              </div>

              <div className="space-y-2">
                <label htmlFor="local-contact-numbers" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Or check specific contact phone numbers locally (one per line or comma-separated):
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <textarea
                    id="local-contact-numbers"
                    rows={2}
                    value={localNumbersInput}
                    onChange={(e) => setLocalNumbersInput(e.target.value)}
                    placeholder="+14155550102, +447700900103"
                    className="flex-1 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={matchingBusy || !localNumbersInput.trim()}
                    onClick={() => {
                      const normalized = extractNormalizedPhonesFromText(localNumbersInput, currentUser.country_code || '+1');
                      runHashMatching(normalized);
                    }}
                    className="min-h-[40px] px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl whitespace-nowrap"
                  >
                    {matchingBusy ? 'Hashing & Matching...' : 'Match Numbers Privately'}
                  </button>
                </div>
              </div>

              {matchedCountInfo && <p className="text-xs font-mono text-slate-600 dark:text-slate-400">{matchedCountInfo}</p>}

              {matchedUsers.length > 0 && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900">
                  {matchedUsers.map((m) => (
                    <div key={m.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center font-semibold">
                          {m.avatar_url ? (
                            <img src={m.avatar_url} alt={m.display_name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                          ) : (
                            (m.display_name || 'U').slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold flex items-center gap-1">
                            <span className="truncate">{m.display_name}</span>
                            {m.verified && <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                          </div>
                          <div className="font-mono text-slate-500 truncate">@{m.username || 'user'}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!m.already_contact && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch('/api/contacts', { method: 'POST', body: JSON.stringify({ contactUserId: m.id }) });
                              setMatchedUsers((prev) => prev.map((x) => (x.id === m.id ? { ...x, already_contact: true } : x)));
                              await onRefreshContacts();
                            }}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold"
                          >
                            Add Contact
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            if (!m.already_contact) {
                              await apiFetch('/api/contacts', { method: 'POST', body: JSON.stringify({ contactUserId: m.id }) });
                              await onRefreshContacts();
                            }
                            await onOpenDirectChat(m.id);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold"
                        >
                          Message
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Add / Discover Contact */}
          <form onSubmit={handleAddContact} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={addQuery}
                onChange={(e) => handleDiscover(e.target.value)}
                placeholder="Add by phone (+14155550102) or @username..."
                className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <button
                type="submit"
                className="min-h-[44px] px-5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                <span>Add Contact</span>
              </button>
            </div>
            {feedback && <p className="text-xs text-blue-600 dark:text-blue-400">{feedback}</p>}
            {discoverResults.length > 0 && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900">
                {discoverResults.map((u) => (
                  <div key={u.id} className="p-2.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold">{u.display_name}</span> · <span className="font-mono">{u.phone_e164}</span>
                      {u.username && <span> · @{u.username}</span>}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch('/api/contacts', { method: 'POST', body: JSON.stringify({ contactUserId: u.id }) });
                        setDiscoverResults([]);
                        setAddQuery('');
                        await onRefreshContacts();
                      }}
                      className="px-2.5 py-1 bg-slate-900 dark:bg-blue-600 text-white rounded-md font-medium"
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>

          {/* Filter & Sort Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              {(['all', 'online', 'favorites', 'blocked'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize ${
                    filter === f ? 'bg-white dark:bg-slate-900 shadow-sm text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter directory..."
                  className="min-h-[38px] pl-8 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <select
                aria-label="Sort contacts"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'favorites' | 'alpha' | 'recent')}
                className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="favorites">Favorites First</option>
                <option value="alpha">Alphabetical</option>
                <option value="recent">Recently Active</option>
              </select>
            </div>
          </div>

          {/* Contact Rows */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">No contacts match this view.</div>
            ) : (
              filtered.map((c) => (
                <div key={c.contact_user_id} className="p-4 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <button
                    type="button"
                    onClick={() => setSelectedContact(c)}
                    className="flex items-center gap-3 text-left min-w-0 flex-1"
                  >
                    <div className="w-11 h-11 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center font-semibold">
                      {c.avatar_url ? (
                        <img src={c.avatar_url} alt={c.display_name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                      ) : (
                        (c.display_name || 'U').slice(0, 2).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-sm truncate">{c.local_alias || c.display_name}</span>
                        {c.verified && <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        {c.is_favorite && <Star className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
                      </div>
                      <div className="text-xs text-slate-500 font-mono truncate">
                        {formatPhoneDisplay(c.phone_e164)} · {c.presence_status} · {c.category}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenDirectChat(c.contact_user_id)}
                      aria-label={`Message ${c.display_name}`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-blue-50 dark:hover:bg-blue-950 text-blue-600"
                    >
                      <MessageSquare className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartCall(c.contact_user_id, c.display_name, 'voice')}
                      aria-label={`Voice call ${c.display_name}`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartCall(c.contact_user_id, c.display_name, 'video')}
                      aria-label={`Video call ${c.display_name}`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Video className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Contact Profile Drawer */}
      {selectedContact && (
        <aside className="w-full sm:w-96 border-l border-slate-200 dark:border-slate-800 p-6 overflow-y-auto bg-slate-50 dark:bg-slate-950 space-y-5 shrink-0">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold">Contact Profile</h2>
            <button type="button" onClick={() => setSelectedContact(null)} className="text-xs text-slate-500 hover:text-slate-900">
              Close
            </button>
          </div>

          <div className="flex flex-col items-center text-center space-y-2">
            <div className="w-20 h-20 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800">
              {selectedContact.avatar_url && (
                <img src={selectedContact.avatar_url} alt={selectedContact.display_name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
              )}
            </div>
            <div className="font-display text-lg font-bold">{selectedContact.local_alias || selectedContact.display_name}</div>
            <div className="text-xs font-mono text-slate-500">
              @{selectedContact.username || 'unassigned'} · {formatPhoneDisplay(selectedContact.phone_e164)}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">{selectedContact.bio || selectedContact.status_text}</p>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <QrCode className="w-3.5 h-3.5 text-blue-600" />
              <span>E2EE Safety Number</span>
            </div>
            <p className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
              {computeSafetyNumber(currentUser.public_key, selectedContact.public_key)}
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="contact-alias" className="block text-xs font-medium mb-1">Local Alias</label>
              <input
                id="contact-alias"
                value={selectedContact.local_alias || ''}
                onChange={(e) => setSelectedContact({ ...selectedContact, local_alias: e.target.value })}
                onBlur={() => updateContact(selectedContact.contact_user_id, { local_alias: selectedContact.local_alias })}
                placeholder="Custom display nickname"
                className="w-full min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <div>
              <label htmlFor="contact-notes" className="block text-xs font-medium mb-1">Private Notes</label>
              <textarea
                id="contact-notes"
                rows={3}
                value={selectedContact.notes}
                onChange={(e) => setSelectedContact({ ...selectedContact, notes: e.target.value })}
                onBlur={() => updateContact(selectedContact.contact_user_id, { notes: selectedContact.notes })}
                className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
          </div>

          <div className="space-y-2 pt-2">
            <button
              type="button"
              onClick={() => updateContact(selectedContact.contact_user_id, { is_favorite: !selectedContact.is_favorite })}
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs flex items-center justify-between"
            >
              <span>{selectedContact.is_favorite ? 'Remove from Favorites' : 'Add to Favorites'}</span>
              <Star className="w-4 h-4 text-amber-500" />
            </button>
            <button
              type="button"
              onClick={() => updateContact(selectedContact.contact_user_id, { is_pinned: !selectedContact.is_pinned })}
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs flex items-center justify-between"
            >
              <span>{selectedContact.is_pinned ? 'Unpin Contact' : 'Pin Contact'}</span>
              <Pin className="w-4 h-4 text-blue-600" />
            </button>
            <button
              type="button"
              onClick={() => updateContact(selectedContact.contact_user_id, { is_blocked: !selectedContact.is_blocked })}
              className="w-full min-h-[40px] px-3 rounded-lg border border-red-200 dark:border-red-900 text-red-600 text-xs flex items-center justify-between"
            >
              <span>{selectedContact.is_blocked ? 'Unblock Contact' : 'Block Contact'}</span>
              <Ban className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/contacts/${selectedContact.contact_user_id}`, { method: 'DELETE' });
                setSelectedContact(null);
                await onRefreshContacts();
              }}
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 text-xs flex items-center justify-between"
            >
              <span>Remove Contact</span>
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Contact Discovery Permission Modal */}
      {showPermissionModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold flex items-center gap-2">
                <Lock className="w-4 h-4 text-blue-600" />
                Contact Access Permission
              </h2>
              <button type="button" onClick={() => setShowPermissionModal(false)} aria-label="Close permission prompt">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 space-y-2 leading-relaxed">
              <p>
                Messenger Pro requests your permission before reading phone numbers from your device contacts or local contact files.
              </p>
              <ul className="list-disc pl-4 space-y-1">
                <li>Your raw phone numbers are hashed locally with SHA-256 before leaving your device.</li>
                <li>Your entire address book is never uploaded, shared, or stored on Messenger Pro servers.</li>
                <li>Only users who enabled contact discoverability in Privacy Controls are shown.</li>
              </ul>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPermissionModal(false)}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Not Now
              </button>
              <button
                type="button"
                onClick={async () => {
                  await persistContactsPermission(true);
                  setShowPermissionModal(false);
                  setShowDiscoveryPanel(true);
                }}
                className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                Allow Contact Hashing
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
