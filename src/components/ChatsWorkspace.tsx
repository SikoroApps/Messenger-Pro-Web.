import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BarChart2,
  Bookmark,
  Check,
  CheckCheck,
  Clock,
  Copy,
  CornerUpLeft,
  Download,
  Edit3,
  EyeOff,
  FileText,
  Forward,
  History,
  Image as ImageIcon,
  Lock,
  Mic,
  MoreVertical,
  Paperclip,
  Phone,
  Pin,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Smile,
  Sparkles,
  Square,
  Star,
  Trash2,
  Users,
  Video,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeSafetyNumber, decryptE2eeMessage, encryptE2eeMessage, isSuspiciousUrl, parseMessageFormatting } from '../lib/crypto';
import { ImageEditorModal } from './ImageEditorModal';
import type { ContactRecord, ConversationSummary, MessageRecord, UserProfile } from '../lib/types';

interface ChatsWorkspaceProps {
  currentUser: UserProfile;
  conversations: ConversationSummary[];
  contacts: ContactRecord[];
  activeConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  onRefreshConversations: () => Promise<void>;
  onStartCall: (peerId: string, peerName: string, callType: 'voice' | 'video', conversationId: string) => void;
  typingMap: Record<string, string>;
  onSendTyping: (conversationId: string, active: boolean) => void;
  wsLastEventTs: number;
  chatWallpaper?: string;
}

const QUICK_EMOJIS = ['👍', '❤️', '🔥', '🎉', '👀', '✅'];

const WALLPAPER_CLASSES: Record<string, string> = {
  default: 'bg-slate-50/40 dark:bg-slate-950/30',
  ocean: 'bg-gradient-to-b from-sky-50/70 to-blue-50/40 dark:from-sky-950/30 dark:to-slate-950/50',
  sage: 'bg-gradient-to-b from-emerald-50/70 to-teal-50/40 dark:from-emerald-950/30 dark:to-slate-950/50',
  warm: 'bg-gradient-to-b from-amber-50/70 to-orange-50/40 dark:from-amber-950/20 dark:to-slate-950/50',
  midnight: 'bg-slate-100/80 dark:bg-slate-950',
};

export const ChatsWorkspace: React.FC<ChatsWorkspaceProps> = ({
  currentUser,
  conversations,
  contacts,
  activeConversationId,
  onSelectConversation,
  onRefreshConversations,
  onStartCall,
  typingMap,
  onSendTyping,
  wsLastEventTs,
  chatWallpaper = 'default',
}) => {
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups' | 'today' | 'muted' | 'archived'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [hasMoreMsgs, setHasMoreMsgs] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [msgSearch, setMsgSearch] = useState('');
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [replyTo, setReplyTo] = useState<MessageRecord | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [historyMsg, setHistoryMsg] = useState<MessageRecord | null>(null);
  const [forwardMsg, setForwardMsg] = useState<MessageRecord | null>(null);
  const [forwardTargets, setForwardTargets] = useState<string[]>([]);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [selectedGroupMembers, setSelectedGroupMembers] = useState<string[]>([]);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showGalleryModal, setShowGalleryModal] = useState(false);
  const [galleryTab, setGalleryTab] = useState<'media' | 'docs' | 'links' | 'pinned'>('media');
  const [showPollModal, setShowPollModal] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '']);
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);
  const [scheduledFor, setScheduledFor] = useState('');
  const [viewOnceUpload, setViewOnceUpload] = useState(false);
  const [pendingImageEditFile, setPendingImageEditFile] = useState<File | null>(null);
  const [viewOnceReveal, setViewOnceReveal] = useState<{ filename: string; download_url: string; mime_type: string } | null>(null);
  const [e2eeEnvelopeMode, setE2eeEnvelopeMode] = useState(false);
  const [decryptedMap, setDecryptedMap] = useState<Record<string, string>>({});
  const [showAiStrip, setShowAiStrip] = useState(false);
  const [aiSmartReplies, setAiSmartReplies] = useState<string[]>([]);
  const [aiThreadSummary, setAiThreadSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [pendingAttachment, setPendingAttachment] = useState<{
    id: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    download_url: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [offlineQueue, setOfflineQueue] = useState<Array<{ conversationId: string; body: string }>>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [linkConfirmUrl, setLinkConfirmUrl] = useState<string | null>(null);
  const [activeEmojiMsgId, setActiveEmojiMsgId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  );

  const draftText = activeConversationId ? drafts[activeConversationId] ?? '' : '';
  const setDraftText = (val: string) => {
    if (!activeConversationId) return;
    setDrafts((prev) => ({ ...prev, [activeConversationId]: val }));
  };

  const fetchMessages = async (convId: string) => {
    setLoadingMsgs(true);
    try {
      const res = await apiFetch<{ messages: MessageRecord[]; hasMore?: boolean }>(`/api/conversations/${convId}/messages?limit=40`);
      setMessages(res.messages);
      setHasMoreMsgs(Boolean(res.hasMore));
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setLoadingMsgs(false);
    }
  };

  const loadOlderMessages = async () => {
    if (!activeConversationId || messages.length === 0 || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const oldest = messages[0].created_at;
      const res = await apiFetch<{ messages: MessageRecord[]; hasMore?: boolean }>(
        `/api/conversations/${activeConversationId}/messages?limit=40&before=${encodeURIComponent(oldest)}`
      );
      setMessages((prev) => [...res.messages, ...prev]);
      setHasMoreMsgs(Boolean(res.hasMore));
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      setHasMoreMsgs(false);
      return;
    }
    setAiSmartReplies([]);
    setAiThreadSummary(null);
    fetchMessages(activeConversationId);
  }, [activeConversationId, wsLastEventTs]);

  useEffect(() => {
    if (!activeConv?.peer_public_key) return;
    let cancelled = false;
    const decodeAll = async () => {
      const next: Record<string, string> = {};
      for (const m of messages) {
        if (m.body.startsWith('[E2EE:AES-GCM:v1]')) {
          try {
            next[m.id] = await decryptE2eeMessage(m.body, currentUser.public_key, activeConv.peer_public_key!);
          } catch {
            next[m.id] = '[Encrypted envelope — unable to verify key]';
          }
        }
      }
      if (!cancelled && Object.keys(next).length > 0) {
        setDecryptedMap((prev) => ({ ...prev, ...next }));
      }
    };
    decodeAll();
    return () => {
      cancelled = true;
    };
  }, [messages, activeConv?.peer_public_key, currentUser.public_key]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  // Flush offline queue when online
  useEffect(() => {
    const flush = async () => {
      if (!navigator.onLine || offlineQueue.length === 0) return;
      const items = [...offlineQueue];
      setOfflineQueue([]);
      for (const item of items) {
        try {
          await apiFetch(`/api/conversations/${item.conversationId}/messages`, {
            method: 'POST',
            body: JSON.stringify({ body: item.body }),
          });
        } catch {
          setOfflineQueue((q) => [...q, item]);
        }
      }
      if (activeConversationId) fetchMessages(activeConversationId);
      onRefreshConversations();
    };
    window.addEventListener('online', flush);
    return () => window.removeEventListener('online', flush);
  }, [offlineQueue, activeConversationId]);

  const filteredConversations = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    return conversations.filter((c) => {
      if (filter === 'archived' && !c.archived) return false;
      if (filter !== 'archived' && c.archived) return false;
      if (filter === 'unread' && c.unread_count === 0) return false;
      if (filter === 'groups' && c.type === 'direct') return false;
      if (filter === 'muted' && !c.muted) return false;
      if (filter === 'today' && !(c.last_message_at || '').startsWith(todayStr)) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        return c.title.toLowerCase().includes(q) || (c.last_message_body || '').toLowerCase().includes(q);
      }
      return true;
    });
  }, [conversations, filter, searchTerm]);

  const displayedMessages = useMemo(() => {
    if (!msgSearch.trim()) return messages;
    const q = msgSearch.toLowerCase();
    return messages.filter((m) => m.body.toLowerCase().includes(q) || m.sender_name.toLowerCase().includes(q));
  }, [messages, msgSearch]);

  const sendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeConversationId) return;
    if (editingMsg) {
      if (!draftText.trim()) return;
      try {
        await apiFetch(`/api/messages/${editingMsg.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: draftText.trim() }),
        });
        setEditingMsg(null);
        setDraftText('');
        await fetchMessages(activeConversationId);
        await onRefreshConversations();
      } catch (err) {
        setErrorBanner((err as Error).message);
      }
      return;
    }

    if (!draftText.trim() && !pendingAttachment) return;

    if (!navigator.onLine) {
      setOfflineQueue((q) => [...q, { conversationId: activeConversationId, body: draftText.trim() }]);
      setDraftText('');
      setErrorBanner('Offline: message queued and will send automatically when reconnected.');
      return;
    }

    const msgType = pendingAttachment
      ? pendingAttachment.mime_type.startsWith('image/')
        ? 'image'
        : pendingAttachment.mime_type.startsWith('video/')
          ? 'video'
          : pendingAttachment.mime_type.startsWith('audio/')
            ? 'audio'
            : 'file'
      : 'text';

    try {
      let bodyToSend = draftText.trim();
      if (e2eeEnvelopeMode && activeConv?.peer_public_key && bodyToSend) {
        bodyToSend = await encryptE2eeMessage(bodyToSend, currentUser.public_key, activeConv.peer_public_key);
      }

      await apiFetch(`/api/conversations/${activeConversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: bodyToSend,
          msg_type: msgType,
          reply_to_id: replyTo?.id || null,
          attachment_id: pendingAttachment?.id || null,
          scheduled_for: showSchedulePicker && scheduledFor ? new Date(scheduledFor).toISOString() : null,
          view_once: viewOnceUpload,
        }),
      });
      setDraftText('');
      setReplyTo(null);
      setPendingAttachment(null);
      setShowSchedulePicker(false);
      setScheduledFor('');
      setViewOnceUpload(false);
      onSendTyping(activeConversationId, false);
      await fetchMessages(activeConversationId);
      await onRefreshConversations();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleFileUpload = async (file: File, forceViewOnce?: boolean) => {
    setUploading(true);
    setErrorBanner(null);
    const useViewOnce = forceViewOnce ?? viewOnceUpload;
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{
        attachment: { id: string; filename: string; mime_type: string; size_bytes: number; download_url: string };
      }>('/api/attachments/upload', {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          base64Data,
          viewOnce: useViewOnce,
        }),
      });
      setViewOnceUpload(useViewOnce);
      setPendingAttachment(res.attachment);
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleSelectedFile = (file: File) => {
    if (file.type.startsWith('image/') && file.type !== 'image/gif') {
      setPendingImageEditFile(file);
      return;
    }
    handleFileUpload(file);
  };

  const runInChatAi = async (action: 'replies' | 'summary') => {
    const contextLines = messages.slice(-12).map((m) => `${m.sender_name}: ${decryptedMap[m.id] || m.body}`);
    if (contextLines.length === 0) return;
    setAiLoading(true);
    setErrorBanner(null);
    try {
      if (action === 'replies') {
        const res = await apiFetch<{ replies: string[] }>('/api/ai/smart-replies', {
          method: 'POST',
          body: JSON.stringify({ messages: contextLines }),
        });
        setAiSmartReplies(res.replies);
      } else {
        const res = await apiFetch<{ text: string }>('/api/ai/task', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'summarize',
            input: contextLines.join('\n'),
          }),
        });
        setAiThreadSummary(res.text);
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setAiLoading(false);
    }
  };

  const toggleVoiceRecording = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const file = new File([blob], `voice_${Date.now()}.webm`, { type: 'audio/webm' });
        await handleFileUpload(file);
      };
      mediaRecorderRef.current = mr;
      mr.start();
      setRecordingSec(0);
      setRecording(true);
    } catch {
      setErrorBanner('Microphone unavailable in this browser environment.');
    }
  };

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupTitle.trim()) return;
    try {
      const res = await apiFetch<{ conversationId: string }>('/api/conversations/group', {
        method: 'POST',
        body: JSON.stringify({ title: groupTitle.trim(), description: groupDesc.trim(), memberIds: selectedGroupMembers }),
      });
      setShowGroupModal(false);
      setGroupTitle('');
      setGroupDesc('');
      setSelectedGroupMembers([]);
      await onRefreshConversations();
      onSelectConversation(res.conversationId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const createPoll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversationId || !pollQuestion.trim()) return;
    const opts = pollOptions.filter((o) => o.trim()).map((label, idx) => ({ id: `opt_${idx}`, label: label.trim(), votes: [] }));
    if (opts.length < 2) {
      setErrorBanner('Provide at least two poll options.');
      return;
    }
    try {
      await apiFetch(`/api/conversations/${activeConversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: pollQuestion.trim(),
          msg_type: 'poll',
          metadata: { poll: { question: pollQuestion.trim(), closed: false, options: opts } },
        }),
      });
      setShowPollModal(false);
      setPollQuestion('');
      setPollOptions(['', '']);
      await fetchMessages(activeConversationId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const renderMessageBody = (text: string) => {
    const segments = parseMessageFormatting(text);
    return segments.map((seg, i) => {
      if (seg.type === 'bold') return <strong key={i}>{seg.value}</strong>;
      if (seg.type === 'italic') return <em key={i}>{seg.value}</em>;
      if (seg.type === 'underline') return <span key={i} className="underline">{seg.value}</span>;
      if (seg.type === 'strike') return <span key={i} className="line-through">{seg.value}</span>;
      if (seg.type === 'code')
        return (
          <code key={i} className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-xs">
            {seg.value}
          </code>
        );
      if (seg.type === 'link') {
        const risk = isSuspiciousUrl(seg.value);
        return (
          <button
            key={i}
            type="button"
            onClick={() => setLinkConfirmUrl(seg.value)}
            className={`underline font-medium inline-flex items-center gap-1 ${risk.suspicious ? 'text-amber-300' : ''}`}
          >
            {seg.value}
          </button>
        );
      }
      if (seg.type === 'mention' || seg.type === 'hashtag') {
        return (
          <span key={i} className="font-semibold underline decoration-dotted">
            {seg.value}
          </span>
        );
      }
      return <span key={i}>{seg.value}</span>;
    });
  };

  const safetyNumber = useMemo(() => {
    if (!activeConv?.peer_public_key) return null;
    return computeSafetyNumber(currentUser.public_key, activeConv.peer_public_key);
  }, [activeConv, currentUser.public_key]);

  return (
    <div className="flex-1 flex h-full min-h-0 overflow-hidden bg-white dark:bg-slate-900">
      {/* Conversations List Pane */}
      <section
        aria-label="Conversation List"
        className={`${
          activeConversationId ? 'hidden md:flex' : 'flex'
        } w-full md:w-80 lg:w-96 flex-col border-r border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 min-h-0`}
      >
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-lg font-bold tracking-tight">Messages</h1>
            <button
              type="button"
              onClick={() => setShowGroupModal(true)}
              aria-label="Create New Group"
              className="min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Group</span>
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Search conversations"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search chats..."
              className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {(['all', 'unread', 'groups', 'today', 'muted', 'archived'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap shrink-0 transition-colors ${
                  filter === tab
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {filteredConversations.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No conversations match this filter. Start a chat from Contacts or create a group.
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const isSelected = conv.id === activeConversationId;
              const timeStr = conv.last_message_at
                ? new Date(conv.last_message_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '';
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onSelectConversation(conv.id)}
                  className={`w-full min-h-[68px] px-4 py-3 text-left flex items-start gap-3 transition-colors ${
                    isSelected
                      ? 'bg-blue-50/80 dark:bg-blue-950/30'
                      : 'hover:bg-slate-100/70 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="w-11 h-11 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center font-display font-semibold text-sm text-slate-700 dark:text-slate-200">
                    {conv.avatar_url ? (
                      <img src={conv.avatar_url} alt={conv.title} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : conv.type === 'group' ? (
                      <Users className="w-5 h-5" />
                    ) : (
                      conv.title.slice(0, 2).toUpperCase()
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm truncate text-slate-900 dark:text-white">{conv.title}</span>
                      <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">{timeStr}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {typingMap[conv.id]
                          ? `${typingMap[conv.id]} is typing...`
                          : conv.last_message_body || (conv.last_message_type ? `[${conv.last_message_type}]` : 'No messages yet')}
                      </p>
                      <div className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-500 font-mono tabular-nums">
                        {conv.pinned && <Pin className="w-3 h-3 text-blue-600" />}
                        {conv.muted && <VolumeX className="w-3 h-3" />}
                        {conv.unread_count > 0 && (
                          <span className="font-bold text-blue-600 dark:text-blue-400">{conv.unread_count} new</span>
                        )}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Active Conversation Workspace */}
      <section
        aria-label="Active Conversation"
        className={`${activeConversationId ? 'flex' : 'hidden md:flex'} flex-1 flex-col min-w-0 min-h-0`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files?.[0];
          if (file) handleSelectedFile(file);
        }}
      >
        {!activeConv ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <ShieldCheck className="w-10 h-10 text-blue-600 mb-3" />
            <h2 className="font-display text-xl font-semibold">Select a conversation</h2>
            <p className="text-sm text-slate-500 max-w-md mt-2">
              Choose an existing thread on the left or start a new encrypted one-to-one chat from your Contacts directory.
            </p>
          </div>
        ) : (
          <>
            {/* Conversation Header */}
            <header className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 bg-white dark:bg-slate-900 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectConversation(null)}
                  aria-label="Back to conversations"
                  className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <CornerUpLeft className="w-5 h-5" />
                </button>
                <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center font-semibold text-sm">
                  {activeConv.avatar_url ? (
                    <img src={activeConv.avatar_url} alt={activeConv.title} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                  ) : (
                    activeConv.title.slice(0, 2).toUpperCase()
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="font-display font-semibold text-sm sm:text-base truncate">{activeConv.title}</h2>
                    {activeConv.disappearing_ttl > 0 && (
                      <span className="text-[11px] font-mono text-amber-600 dark:text-amber-400 shrink-0">24h auto-expire</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {typingMap[activeConv.id]
                      ? `${typingMap[activeConv.id]} is typing...`
                      : activeConv.type === 'direct'
                        ? `${activeConv.peer_presence || 'offline'} · E2EE Verified`
                        : `${activeConv.member_count || 1} members · ${activeConv.type}`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {activeConv.peer_user_id && (
                  <>
                    <button
                      type="button"
                      onClick={() => onStartCall(activeConv.peer_user_id!, activeConv.title, 'voice', activeConv.id)}
                      aria-label="Start Voice Call"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartCall(activeConv.peer_user_id!, activeConv.title, 'video', activeConv.id)}
                      aria-label="Start Video Call"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Video className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowMsgSearch((s) => !s)}
                  aria-label="Search within conversation"
                  className="hidden sm:flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <Search className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowGalleryModal(true)}
                  aria-label="Shared Media and Pinned Messages"
                  className="hidden sm:flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <ImageIcon className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSafetyModal(true)}
                  aria-label="Encryption and Thread Settings"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
              </div>
            </header>

            {showMsgSearch && (
              <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400" />
                <input
                  type="search"
                  value={msgSearch}
                  onChange={(e) => setMsgSearch(e.target.value)}
                  placeholder="Search messages in this thread..."
                  className="flex-1 bg-transparent text-sm focus:outline-none"
                />
                <button type="button" onClick={() => { setMsgSearch(''); setShowMsgSearch(false); }} aria-label="Close message search">
                  <X className="w-4 h-4 text-slate-500" />
                </button>
              </div>
            )}

            {errorBanner && (
              <div role="alert" className="px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between">
                <span>{errorBanner}</span>
                <button type="button" onClick={() => setErrorBanner(null)} aria-label="Dismiss alert">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Message Feed */}
            <div className={`flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 ${WALLPAPER_CLASSES[chatWallpaper] || WALLPAPER_CLASSES.default}`}>
              {hasMoreMsgs && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={loadOlderMessages}
                    className="px-4 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    {loadingOlder ? 'Loading older messages...' : 'Load older messages'}
                  </button>
                </div>
              )}
              {loadingMsgs && messages.length === 0 ? (
                <div className="text-center text-sm text-slate-500 py-8">Loading encrypted message history...</div>
              ) : displayedMessages.length === 0 ? (
                <div className="text-center text-sm text-slate-500 py-8">No messages yet. Say hello below.</div>
              ) : (
                displayedMessages.map((m) => {
                  const isMine = m.sender_id === currentUser.id;
                  const poll = m.metadata?.poll as
                    | { question: string; closed: boolean; options: Array<{ id: string; label: string; votes: string[] }> }
                    | undefined;
                  const displayBody = decryptedMap[m.id] ?? m.body;

                  return (
                    <div key={m.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                      <div className={`max-w-[85%] sm:max-w-[70%] group`}>
                        <div className={`flex items-center gap-2 mb-1 text-[11px] text-slate-500 ${isMine ? 'justify-end' : 'justify-start'}`}>
                          {!isMine && <span className="font-semibold text-slate-700 dark:text-slate-300">{m.sender_name}</span>}
                          {m.forwarded_from_id && <span className="italic">Forwarded</span>}
                          <span className="font-mono tabular-nums">
                            {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          {m.edited_at && (
                            <button
                              type="button"
                              onClick={() => setHistoryMsg(m)}
                              className="underline hover:text-blue-600 inline-flex items-center gap-0.5"
                            >
                              <History className="w-3 h-3" /> edited
                            </button>
                          )}
                          {m.body.startsWith('[E2EE:AES-GCM:v1]') && (
                            <span title="Client-side AES-GCM encrypted" className="inline-flex items-center gap-0.5 text-emerald-600">
                              <Lock className="w-3 h-3" /> E2EE
                            </span>
                          )}
                          {m.is_pinned && <Pin className="w-3 h-3 text-blue-600" />}
                          {m.is_starred && <Star className="w-3 h-3 text-amber-500" />}
                        </div>

                        <div
                          className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed border ${
                            isMine
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          {m.reply_preview && (
                            <div
                              className={`mb-2 px-2.5 py-1.5 rounded-lg text-xs ${
                                isMine ? 'bg-blue-700/70 text-blue-100' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <div className="font-semibold">{m.reply_preview.sender_name}</div>
                              <div className="truncate">{m.reply_preview.body}</div>
                            </div>
                          )}

                          {m.view_once ? (
                            isMine ? (
                              <div className="mb-2 px-3 py-2 rounded-xl border border-blue-400/50 bg-blue-700/40 text-xs font-semibold inline-flex items-center gap-2 text-blue-50">
                                <EyeOff className="w-4 h-4 shrink-0" />
                                <span>
                                  {m.view_once_opened_at
                                    ? 'View-Once Media Opened'
                                    : `View-Once Media Sent (${m.attachment?.filename || 'media'})`}
                                </span>
                              </div>
                            ) : m.attachment ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const res = await apiFetch<{ attachment: { filename: string; download_url: string; mime_type: string } | null }>(
                                      `/api/messages/${m.id}/view-once-open`,
                                      { method: 'POST' }
                                    );
                                    if (res.attachment) setViewOnceReveal(res.attachment);
                                    fetchMessages(activeConv.id);
                                  } catch (err) {
                                    setErrorBanner((err as Error).message);
                                  }
                                }}
                                className="mb-2 px-3 py-2 rounded-xl border border-amber-400/50 bg-amber-500/10 text-xs font-semibold inline-flex items-center gap-2"
                              >
                                <EyeOff className="w-4 h-4" />
                                <span>Tap to View Once ({m.attachment.filename})</span>
                              </button>
                            ) : (
                              <div className="mb-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-xs text-slate-500 inline-flex items-center gap-2">
                                <EyeOff className="w-4 h-4" />
                                <span>View-Once Media Expired</span>
                              </div>
                            )
                          ) : m.attachment ? (
                            <div className="mb-2">
                              {m.attachment.mime_type.startsWith('image/') ? (
                                <img
                                  src={m.attachment.download_url}
                                  alt={m.attachment.filename}
                                  referrerPolicy="no-referrer"
                                  className="rounded-xl max-h-64 object-cover border border-black/10"
                                />
                              ) : m.attachment.mime_type.startsWith('audio/') ? (
                                <audio controls src={m.attachment.download_url} className="max-w-full" />
                              ) : (
                                <a
                                  href={m.attachment.download_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={`flex items-center gap-2 p-2.5 rounded-xl border ${
                                    isMine ? 'bg-blue-700/50 border-blue-500 text-white' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                                  }`}
                                >
                                  <FileText className="w-4 h-4 shrink-0" />
                                  <span className="truncate text-xs font-medium">{m.attachment.filename}</span>
                                  <Download className="w-3.5 h-3.5 shrink-0 ml-auto" />
                                </a>
                              )}
                            </div>
                          ) : null}

                          {poll ? (
                            <div className="space-y-2 min-w-[240px]">
                              <div className="font-semibold">{poll.question}</div>
                              {poll.options.map((opt) => {
                                const totalVotes = poll.options.reduce((s, o) => s + o.votes.length, 0);
                                const pct = totalVotes > 0 ? Math.round((opt.votes.length / totalVotes) * 100) : 0;
                                const voted = opt.votes.includes(currentUser.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={async () => {
                                      await apiFetch(`/api/messages/${m.id}/poll-vote`, {
                                        method: 'POST',
                                        body: JSON.stringify({ optionId: opt.id }),
                                      });
                                      fetchMessages(activeConv.id);
                                    }}
                                    className={`w-full text-left px-3 py-2 rounded-lg text-xs border transition-colors ${
                                      voted
                                        ? 'border-white bg-white/20 font-semibold'
                                        : isMine
                                          ? 'border-blue-400/50 hover:bg-blue-700/40'
                                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    <div className="flex justify-between gap-2">
                                      <span>{opt.label}</span>
                                      <span className="font-mono tabular-nums">{pct}%</span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="whitespace-pre-wrap break-words">{renderMessageBody(displayBody)}</div>
                          )}

                          {isMine && !m.deleted_for_everyone && (
                            <div className="flex items-center justify-end gap-1 mt-1 text-[10px] text-blue-100">
                              {m.receipt_status === 'read' ? (
                                <CheckCheck className="w-3.5 h-3.5" aria-label="Read" />
                              ) : m.receipt_status === 'delivered' ? (
                                <CheckCheck className="w-3.5 h-3.5 opacity-60" aria-label="Delivered" />
                              ) : (
                                <Check className="w-3.5 h-3.5 opacity-60" aria-label="Sent" />
                              )}
                              <span className="capitalize">{m.receipt_status}</span>
                            </div>
                          )}
                        </div>

                        {/* Reactions + Message Action Row */}
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          {m.reactions.map((r) => (
                            <button
                              key={r.emoji}
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/messages/${m.id}/react`, {
                                  method: 'POST',
                                  body: JSON.stringify({ emoji: r.emoji }),
                                });
                                fetchMessages(activeConv.id);
                              }}
                              className="px-2 py-0.5 text-xs rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              {r.emoji} <span className="font-mono tabular-nums">{r.count}</span>
                            </button>
                          ))}

                          {!m.deleted_for_everyone && (
                            <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1">
                              <button
                                type="button"
                                aria-label="React to message"
                                onClick={() => setActiveEmojiMsgId(activeEmojiMsgId === m.id ? null : m.id)}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <Smile className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Reply to message"
                                onClick={() => setReplyTo(m)}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <CornerUpLeft className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Star message"
                                onClick={async () => {
                                  await apiFetch(`/api/messages/${m.id}/star`, {
                                    method: 'POST',
                                    body: JSON.stringify({ is_pinned: m.is_pinned }),
                                  });
                                  fetchMessages(activeConv.id);
                                }}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <Star className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Pin message"
                                onClick={async () => {
                                  await apiFetch(`/api/messages/${m.id}/star`, {
                                    method: 'POST',
                                    body: JSON.stringify({ is_pinned: !m.is_pinned }),
                                  });
                                  fetchMessages(activeConv.id);
                                }}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <Pin className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Forward message"
                                onClick={() => {
                                  setForwardMsg(m);
                                  setForwardTargets([]);
                                }}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <Forward className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Copy message text"
                                onClick={() => navigator.clipboard?.writeText(displayBody)}
                                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              {isMine && (
                                <>
                                  <button
                                    type="button"
                                    aria-label="Edit message"
                                    onClick={() => {
                                      setEditingMsg(m);
                                      setDraftText(m.body);
                                    }}
                                    className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Delete message for everyone"
                                    onClick={async () => {
                                      await apiFetch(`/api/messages/${m.id}`, { method: 'DELETE' });
                                      fetchMessages(activeConv.id);
                                    }}
                                    className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-950 text-red-500"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        {activeEmojiMsgId === m.id && (
                          <div className="mt-1 inline-flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm">
                            {QUICK_EMOJIS.map((em) => (
                              <button
                                key={em}
                                type="button"
                                onClick={async () => {
                                  setActiveEmojiMsgId(null);
                                  await apiFetch(`/api/messages/${m.id}/react`, {
                                    method: 'POST',
                                    body: JSON.stringify({ emoji: em }),
                                  });
                                  fetchMessages(activeConv.id);
                                }}
                                className="px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded text-sm"
                              >
                                {em}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer */}
            <footer className="p-3 sm:p-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0 space-y-2">
              {showAiStrip && (
                <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" /> In-Chat AI Copilot
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={aiLoading}
                        onClick={() => runInChatAi('replies')}
                        className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-medium"
                      >
                        {aiLoading ? 'Working...' : 'Smart Replies'}
                      </button>
                      <button
                        type="button"
                        disabled={aiLoading}
                        onClick={() => runInChatAi('summary')}
                        className="px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-700 font-medium"
                      >
                        Summarize Thread
                      </button>
                      <button type="button" onClick={() => setShowAiStrip(false)} aria-label="Close AI copilot">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  {aiThreadSummary && <p className="text-slate-700 dark:text-slate-200">{aiThreadSummary}</p>}
                  {aiSmartReplies.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {aiSmartReplies.map((r, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setDraftText(r)}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-left"
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(replyTo || editingMsg || pendingAttachment || showSchedulePicker) && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
                  <div className="truncate">
                    {editingMsg && <span>Editing: {editingMsg.body}</span>}
                    {replyTo && (
                      <span>
                        Replying to <strong>{replyTo.sender_name}</strong>: {replyTo.body}
                      </span>
                    )}
                    {pendingAttachment && (
                      <span>
                        Attached: <strong>{pendingAttachment.filename}</strong> ({Math.round(pendingAttachment.size_bytes / 1024)} KB)
                        {viewOnceUpload ? ' · View Once' : ''}
                      </span>
                    )}
                    {showSchedulePicker && (
                      <div className="flex items-center gap-2 mt-1">
                        <label htmlFor="schedule-dt">Schedule send:</label>
                        <input
                          id="schedule-dt"
                          type="datetime-local"
                          value={scheduledFor}
                          onChange={(e) => setScheduledFor(e.target.value)}
                          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Clear composer attachment or reply"
                    onClick={() => {
                      setReplyTo(null);
                      setEditingMsg(null);
                      setPendingAttachment(null);
                      setShowSchedulePicker(false);
                    }}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <form onSubmit={sendMessage} className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) handleSelectedFile(f);
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Attach file or image"
                  disabled={uploading}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={toggleVoiceRecording}
                  aria-label={recording ? 'Stop voice recording' : 'Record voice message'}
                  className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border shrink-0 ${
                    recording
                      ? 'bg-red-600 text-white border-red-600'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => setShowPollModal(true)}
                  aria-label="Create poll"
                  className="hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                >
                  <BarChart2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSchedulePicker((s) => !s)}
                  aria-label="Schedule message"
                  className="hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                >
                  <Clock className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowAiStrip((s) => !s)}
                  aria-label="Toggle AI Copilot"
                  className={`hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border shrink-0 ${
                    showAiStrip
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                </button>
                {activeConv.peer_public_key && (
                  <button
                    type="button"
                    onClick={() => setE2eeEnvelopeMode((v) => !v)}
                    aria-label="Toggle client-side E2EE encryption"
                    title="Encrypt message with Web Crypto AES-GCM before sending"
                    className={`hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border shrink-0 ${
                      e2eeEnvelopeMode
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Lock className="w-4 h-4" />
                  </button>
                )}

                <input
                  type="text"
                  aria-label="Message input"
                  value={recording ? `Recording voice message (${recordingSec}s)...` : draftText}
                  disabled={recording}
                  onChange={(e) => {
                    setDraftText(e.target.value);
                    if (activeConversationId) onSendTyping(activeConversationId, e.target.value.length > 0);
                  }}
                  placeholder={e2eeEnvelopeMode ? 'Write E2EE encrypted message...' : 'Write a message...'}
                  className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />

                <button
                  type="submit"
                  aria-label="Send message"
                  disabled={recording || (!draftText.trim() && !pendingAttachment)}
                  className="min-h-[44px] px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white rounded-xl font-semibold text-sm inline-flex items-center gap-1.5 shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            </footer>
          </>
        )}
      </section>

      {/* Group Creation Modal */}
      {showGroupModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Create Group</h2>
              <button type="button" onClick={() => setShowGroupModal(false)} aria-label="Close group dialog">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={createGroup} className="space-y-4">
              <div>
                <label htmlFor="grp-title" className="block text-xs font-medium mb-1">Group Name</label>
                <input
                  id="grp-title"
                  value={groupTitle}
                  onChange={(e) => setGroupTitle(e.target.value)}
                  placeholder="Product Engineering"
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  required
                />
              </div>
              <div>
                <label htmlFor="grp-desc" className="block text-xs font-medium mb-1">Description</label>
                <input
                  id="grp-desc"
                  value={groupDesc}
                  onChange={(e) => setGroupDesc(e.target.value)}
                  placeholder="Release coordination and sprint updates"
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div>
                <span className="block text-xs font-medium mb-2">Add Members</span>
                <div className="max-h-40 overflow-y-auto space-y-1 border border-slate-200 dark:border-slate-800 rounded-lg p-2">
                  {contacts.map((c) => (
                    <label key={c.contact_user_id} className="flex items-center gap-2 p-1.5 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedGroupMembers.includes(c.contact_user_id)}
                        onChange={(e) => {
                          setSelectedGroupMembers((prev) =>
                            e.target.checked ? [...prev, c.contact_user_id] : prev.filter((id) => id !== c.contact_user_id)
                          );
                        }}
                      />
                      <span>{c.display_name || c.phone_e164}</span>
                    </label>
                  ))}
                </div>
              </div>
              <button type="submit" className="w-full min-h-[44px] bg-blue-600 text-white rounded-xl font-semibold text-sm">
                Create Group
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Poll Modal */}
      {showPollModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Create Poll</h2>
              <button type="button" onClick={() => setShowPollModal(false)} aria-label="Close poll dialog">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={createPoll} className="space-y-3">
              <input
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                placeholder="Ask a question..."
                className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                required
              />
              {pollOptions.map((opt, idx) => (
                <input
                  key={idx}
                  value={opt}
                  onChange={(e) => setPollOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))}
                  placeholder={`Option ${idx + 1}`}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              ))}
              <button
                type="button"
                onClick={() => setPollOptions((p) => [...p, ''])}
                className="text-xs text-blue-600 font-medium"
              >
                + Add option
              </button>
              <button type="submit" className="w-full min-h-[44px] bg-blue-600 text-white rounded-xl font-semibold text-sm">
                Post Poll
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Safety Number & Thread Controls Modal */}
      {showSafetyModal && activeConv && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Thread Security & Options</h2>
              <button type="button" onClick={() => setShowSafetyModal(false)} aria-label="Close thread options">
                <X className="w-5 h-5" />
              </button>
            </div>
            {safetyNumber && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Lock className="w-4 h-4 text-emerald-600" />
                  <span>End-to-End Safety Number</span>
                </div>
                <p className="font-mono text-sm tracking-wider tabular-nums text-slate-800 dark:text-slate-200">{safetyNumber}</p>
                <p className="text-xs text-slate-500">Compare this 30-digit fingerprint with {activeConv.title} to verify key integrity.</p>
              </div>
            )}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setShowSafetyModal(false);
                  setShowMsgSearch(true);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>Search in Thread</span>
                <Search className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowSafetyModal(false);
                  setShowGalleryModal(true);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>Shared Media, Files & Pinned</span>
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await apiFetch(`/api/conversations/${activeConv.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !activeConv.pinned }) });
                  await onRefreshConversations();
                  setShowSafetyModal(false);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>{activeConv.pinned ? 'Unpin Conversation' : 'Pin Conversation'}</span>
                <Pin className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await apiFetch(`/api/conversations/${activeConv.id}`, { method: 'PATCH', body: JSON.stringify({ muted: !activeConv.muted }) });
                  await onRefreshConversations();
                  setShowSafetyModal(false);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>{activeConv.muted ? 'Unmute Notifications' : 'Mute Notifications'}</span>
                <VolumeX className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await apiFetch(`/api/conversations/${activeConv.id}`, { method: 'PATCH', body: JSON.stringify({ archived: !activeConv.archived }) });
                  await onRefreshConversations();
                  setShowSafetyModal(false);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>{activeConv.archived ? 'Unarchive Thread' : 'Archive Thread'}</span>
                <Archive className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  const nextTtl = activeConv.disappearing_ttl > 0 ? 0 : 86400;
                  await apiFetch(`/api/conversations/${activeConv.id}`, { method: 'PATCH', body: JSON.stringify({ disappearing_ttl: nextTtl }) });
                  await onRefreshConversations();
                  setShowSafetyModal(false);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>{activeConv.disappearing_ttl > 0 ? 'Disable Disappearing Messages' : 'Enable 24h Disappearing Messages'}</span>
                <Clock className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([JSON.stringify({ conversation: activeConv, messages }, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${activeConv.title.replace(/\s+/g, '_')}_export.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm flex items-center justify-between"
              >
                <span>Export Conversation JSON</span>
                <Download className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shared Media, Docs, Links & Pinned Gallery */}
      {showGalleryModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Shared Media, Files & Pinned</h2>
              <button type="button" onClick={() => setShowGalleryModal(false)} aria-label="Close shared gallery">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
              {(['media', 'docs', 'links', 'pinned'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setGalleryTab(t)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize ${
                    galleryTab === t ? 'bg-blue-600 text-white' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="max-h-72 overflow-y-auto space-y-2 text-sm">
              {galleryTab === 'pinned' &&
                messages
                  .filter((m) => m.is_pinned || m.is_starred)
                  .map((m) => (
                    <div key={m.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                      <div className="text-xs font-semibold">{m.sender_name}</div>
                      <div className="mt-1">{m.body}</div>
                    </div>
                  ))}
              {galleryTab === 'media' &&
                messages
                  .filter((m) => m.attachment && (m.attachment.mime_type.startsWith('image/') || m.attachment.mime_type.startsWith('video/')))
                  .map((m) => (
                    <div key={m.id} className="flex items-center justify-between p-2 border border-slate-200 dark:border-slate-800 rounded-xl">
                      <span>{m.attachment!.filename}</span>
                      <a href={m.attachment!.download_url} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline">
                        Open
                      </a>
                    </div>
                  ))}
              {galleryTab === 'docs' &&
                messages
                  .filter((m) => m.attachment && !m.attachment.mime_type.startsWith('image/'))
                  .map((m) => (
                    <div key={m.id} className="flex items-center justify-between p-2 border border-slate-200 dark:border-slate-800 rounded-xl">
                      <span>{m.attachment!.filename}</span>
                      <a href={m.attachment!.download_url} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline">
                        Download
                      </a>
                    </div>
                  ))}
              {galleryTab === 'links' &&
                messages
                  .filter((m) => /https?:\/\//.test(m.body))
                  .map((m) => (
                    <div key={m.id} className="p-2 border border-slate-200 dark:border-slate-800 rounded-xl text-xs">
                      {m.body}
                    </div>
                  ))}
            </div>
          </div>
        </div>
      )}

      {/* Forward Message Modal */}
      {forwardMsg && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Forward Message</h2>
              <button type="button" onClick={() => setForwardMsg(null)} aria-label="Close forward dialog">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-300 truncate">
              {decryptedMap[forwardMsg.id] ?? forwardMsg.body}
            </div>
            <div className="max-h-56 overflow-y-auto space-y-1 border border-slate-200 dark:border-slate-800 rounded-xl p-2">
              {conversations.map((c) => (
                <label key={c.id} className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forwardTargets.includes(c.id)}
                    onChange={(e) =>
                      setForwardTargets((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)))
                    }
                  />
                  <span className="font-medium truncate">{c.title}</span>
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={forwardTargets.length === 0}
              onClick={async () => {
                await apiFetch('/api/messages/forward', {
                  method: 'POST',
                  body: JSON.stringify({ messageIds: [forwardMsg.id], targetConversationIds: forwardTargets }),
                });
                setForwardMsg(null);
                setForwardTargets([]);
                await onRefreshConversations();
                if (activeConv) await fetchMessages(activeConv.id);
              }}
              className="w-full min-h-[42px] bg-blue-600 disabled:opacity-50 text-white rounded-xl font-semibold text-xs"
            >
              Forward to {forwardTargets.length} Conversation{forwardTargets.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      )}

      {/* Edit History Modal */}
      {historyMsg && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Message Edit History</h2>
              <button type="button" onClick={() => setHistoryMsg(null)} aria-label="Close edit history">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2 max-h-72 overflow-y-auto text-xs">
              {historyMsg.edit_history.map((h, i) => (
                <div key={i} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
                  <div className="font-mono text-slate-500">{new Date(h.edited_at).toLocaleString()}</div>
                  <div>{h.body}</div>
                </div>
              ))}
              <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 space-y-1">
                <div className="font-mono text-blue-600">Current</div>
                <div>{historyMsg.body}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View-Once Media Reveal Modal */}
      {viewOnceReveal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-950 text-white border border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-xs font-mono text-amber-400">VIEW-ONCE MEDIA · EXPIRES ON CLOSE</div>
              <button type="button" onClick={() => setViewOnceReveal(null)} aria-label="Close view-once media">
                <X className="w-5 h-5" />
              </button>
            </div>
            {viewOnceReveal.mime_type.startsWith('image/') ? (
              <img src={viewOnceReveal.download_url} alt={viewOnceReveal.filename} className="w-full max-h-96 object-contain rounded-xl" />
            ) : (
              <div className="p-4 rounded-xl bg-slate-900 text-xs">{viewOnceReveal.filename}</div>
            )}
          </div>
        </div>
      )}

      {/* Pre-Upload Image Studio */}
      {pendingImageEditFile && (
        <ImageEditorModal
          file={pendingImageEditFile}
          onCancel={() => setPendingImageEditFile(null)}
          onConfirm={(editedFile, useViewOnce) => {
            setPendingImageEditFile(null);
            handleFileUpload(editedFile, useViewOnce);
          }}
        />
      )}

      {/* Link Opening Confirmation */}
      {linkConfirmUrl && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold">External Link Confirmation</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 break-all font-mono">{linkConfirmUrl}</p>
            {isSuspiciousUrl(linkConfirmUrl).suspicious && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200">
                Warning: {isSuspiciousUrl(linkConfirmUrl).reason}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLinkConfirmUrl(null)} className="px-4 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700">
                Cancel
              </button>
              <a
                href={linkConfirmUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setLinkConfirmUrl(null)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white"
              >
                Open Link
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
