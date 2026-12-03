export type PresenceStatus = 'available' | 'busy' | 'dnd' | 'away' | 'invisible' | 'offline';
export type UserRole = 'user' | 'moderator' | 'admin';
export type PrivacyScope = 'everyone' | 'contacts' | 'nobody';

export interface UserProfile {
  id: string;
  phone_e164: string;
  country_code: string;
  username: string | null;
  display_name: string;
  bio: string;
  avatar_url: string | null;
  status_text: string;
  presence_status: PresenceStatus;
  role: UserRole;
  account_status: 'pending_verification' | 'active' | 'suspended';
  verified: boolean;
  phone_verified: boolean;
  phone_verification_status: 'unverified' | 'verified' | string;
  phone_verification_method: string;
  suspended: boolean;
  totp_enabled: boolean;
  pin_enabled: boolean;
  app_lock_enabled: boolean;
  app_lock_mode: 'pin' | 'pattern' | null;
  public_key: string;
  created_at: string;
  last_login_at: string;
  onboarding_completed: boolean;
}

export interface MatchedContactUser {
  id: string;
  display_name: string;
  username: string | null;
  avatar_url: string | null;
  verified: boolean;
  public_key: string;
  phone_hash: string;
  already_contact: boolean;
}

export interface DeviceApprovalRequest {
  id: string;
  purpose: 'activate' | 'login' | 'password_reset';
  device_name: string;
  device_os: string;
  ip_addr: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  expires_at: string;
  created_at: string;
}

export interface SessionInfo {
  id: string;
  device_name: string;
  device_os: string;
  ip_addr: string;
  trusted: boolean;
  expires_at: string;
  created_at: string;
  is_current?: boolean;
}

export interface ContactRecord {
  contact_user_id: string;
  phone_e164: string;
  username: string | null;
  display_name: string;
  avatar_url: string | null;
  bio: string;
  status_text: string;
  presence_status: PresenceStatus;
  verified: boolean;
  public_key: string;
  last_login_at: string;
  local_alias: string | null;
  notes: string;
  category: string;
  is_favorite: boolean;
  is_pinned: boolean;
  is_blocked: boolean;
}

export interface ConversationSummary {
  id: string;
  type: 'direct' | 'group' | 'channel';
  title: string;
  description: string;
  avatar_url: string | null;
  community_id: string | null;
  disappearing_ttl: number;
  member_role: 'owner' | 'admin' | 'moderator' | 'member';
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  folder: string;
  unread_count: number;
  last_message_body: string | null;
  last_message_type: string | null;
  last_message_at: string | null;
  peer_user_id?: string | null;
  peer_presence?: PresenceStatus;
  peer_phone?: string | null;
  peer_public_key?: string | null;
  member_count?: number;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  user_ids: string[];
}

export interface MessageRecord {
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar: string | null;
  body: string;
  msg_type: 'text' | 'image' | 'video' | 'audio' | 'file' | 'poll' | 'event' | 'system';
  reply_to_id: string | null;
  reply_preview?: { sender_name: string; body: string } | null;
  forwarded_from_id: string | null;
  attachment_id: string | null;
  attachment?: {
    id: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    download_url: string;
    sha256: string;
  } | null;
  metadata: Record<string, unknown>;
  edited_at: string | null;
  edit_history: Array<{ body: string; edited_at: string }>;
  deleted_for_everyone: boolean;
  scheduled_for: string | null;
  expires_at: string | null;
  view_once: boolean;
  view_once_opened_at?: string | null;
  receipt_status: 'sent' | 'delivered' | 'read';
  reactions: MessageReaction[];
  is_pinned: boolean;
  is_starred: boolean;
  created_at: string;
}

export interface CallRecord {
  id: string;
  conversation_id: string | null;
  caller_id: string;
  caller_name: string;
  peer_id: string;
  peer_name: string;
  call_type: 'voice' | 'video';
  status: 'ringing' | 'connected' | 'ended' | 'missed' | 'rejected';
  duration_sec: number;
  started_at: string;
  ended_at: string | null;
}

export interface CallLinkRecord {
  id: string;
  creator_id: string;
  creator_name?: string;
  title: string;
  call_type: 'voice' | 'video';
  created_at: string;
  expires_at: string;
}

export interface CallSignalPayload {
  callId?: string;
  roomId?: string;
  fromUserId: string;
  targetUserId?: string;
  signalType: 'offer' | 'answer' | 'ice' | 'hold' | 'resume' | 'hangup' | 'hand-raise' | 'room-join' | 'room-leave';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  raised?: boolean;
  senderName?: string;
  callType?: 'voice' | 'video';
}

export interface CommunityMemberRecord {
  user_id: string;
  display_name: string;
  username: string | null;
  avatar_url: string | null;
  role: string;
  presence_status: PresenceStatus;
  joined_at: string;
}

export interface CommunityRecord {
  id: string;
  name: string;
  description: string;
  banner_url: string | null;
  is_public: boolean;
  rules: string;
  owner_id: string;
  member_count: number;
  is_member: boolean;
  my_role?: string;
  channels: ConversationSummary[];
  created_at: string;
}

export interface StatusUpdateRecord {
  id: string;
  user_id: string;
  author_name: string;
  author_avatar: string | null;
  media_type: 'text' | 'image';
  content: string;
  bg_color: string;
  font_style: string;
  location_tag: string | null;
  audience: 'everyone' | 'contacts' | 'custom';
  view_count: number;
  viewed_by_me: boolean;
  expires_at: string;
  created_at: string;
}

export interface SocialPostRecord {
  id: string;
  author_id: string;
  author_name: string;
  author_username: string | null;
  author_avatar: string | null;
  body: string;
  media_url: string | null;
  privacy: 'public' | 'contacts';
  hashtags: string[];
  likes_count: number;
  liked_by_me: boolean;
  is_following_author?: boolean;
  author_followers_count?: number;
  comments_count: number;
  comments: Array<{
    id: string;
    author_name: string;
    body: string;
    created_at: string;
  }>;
  created_at: string;
}

export interface PlatformAnnouncement {
  id: string;
  title: string;
  body: string;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  user_id: string;
  title: string;
  description: string;
  source_message_id: string | null;
  due_at: string | null;
  completed: boolean;
  created_at: string;
}

export interface NoteRecord {
  id: string;
  user_id: string;
  title: string;
  content: string;
  updated_at: string;
}

export interface CalendarEventRecord {
  id: string;
  conversation_id: string | null;
  creator_id: string;
  title: string;
  description: string;
  starts_at: string;
  meeting_link: string;
  created_at: string;
}

export interface NotificationRecord {
  id: string;
  category: 'message' | 'call' | 'security' | 'social' | 'system' | 'task';
  title: string;
  body: string;
  link_target: string | null;
  is_read: boolean;
  created_at: string;
}

export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  accent_color: string;
  font_size: 'sm' | 'md' | 'lg';
  density: 'compact' | 'comfortable';
  language: string;
  rtl_enabled: boolean;
  high_contrast: boolean;
  reduced_motion: boolean;
  low_data_mode: boolean;
  auto_download: 'always' | 'wifi' | 'never';
  chat_wallpaper: string;
  contacts_permission_granted: boolean;
  privacy: {
    last_seen: PrivacyScope;
    online_status: PrivacyScope;
    profile_photo: PrivacyScope;
    bio: PrivacyScope;
    read_receipts: boolean;
    typing_indicators: boolean;
    group_invites: PrivacyScope;
    phone_visibility: PrivacyScope;
    discoverable_by_phone: PrivacyScope;
    discoverable_by_contacts_match: boolean;
  };
  notifications: {
    sound: boolean;
    vibration: boolean;
    preview_text: boolean;
    quiet_hours: boolean;
  };
}

export interface BackupRecord {
  id: string;
  label: string;
  encrypted_hash: string;
  item_count: number;
  size_bytes: number;
  created_at: string;
}

export interface FeatureRegistryEntry {
  id: string;
  number: number;
  phase: number;
  phaseName: string;
  title: string;
  description: string;
  status: 'VERIFIED' | 'IMPLEMENTED' | 'BLOCKED' | 'IN_PROGRESS';
  platformScope: 'Full-Stack Web + Android Spec' | 'Web Verified / Android Source' | 'Requires External Provisioning';
  dependencies: string[];
  files: string[];
  tests: string[];
  evidence: string;
}
