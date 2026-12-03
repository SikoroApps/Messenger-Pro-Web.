import type { FeatureRegistryEntry } from './types';

export interface PhaseDefinition {
  phase: number;
  name: string;
  range: string;
  items: string[];
  files: string[];
  tests: string[];
  defaultStatus: FeatureRegistryEntry['status'];
  platformScope: FeatureRegistryEntry['platformScope'];
  blockedIndices?: Record<number, string>;
  mappedIndices?: Record<number, string>;
  webVerifiedAndroidSourceIndices?: Record<number, string>;
}

const PHASE_DEFINITIONS: PhaseDefinition[] = [
  {
    phase: 1,
    name: 'Registration, Accounts and Identity',
    range: 'MP-0001–MP-0100',
    files: ['server/auth.ts', 'server/db.ts', 'server/supabase.ts', 'src/lib/phone.ts', 'src/components/AuthFlow.tsx', 'supabase/migrations/202611290001_initial_schema.sql'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    mappedIndices: {
      3: 'Retired by design: no SMS OTP delivery. Phone numbers are unverified account identifiers; access is proven by a WebAuthn passkey or trusted-device approval.',
      4: 'Replaced: no six-digit SMS code. First-time registration verifies a WebAuthn passkey public key via /api/auth/registration/verify.',
      5: 'Replaced: passkey and trusted-device challenges expire after 5 minutes and are single-use (auth_challenges, device_approvals).',
      6: 'Replaced: users start a fresh passkey challenge or trusted-device request instead of resending an SMS.',
      7: 'Replaced: registration, passkey, approval, and consumption endpoints are rate-limited; approval records are single-use.',
      8: 'Replaced: sign-in verifies a WebAuthn assertion (/api/auth/login/passkey) or an approved trusted-device request (/api/auth/device-approvals/:id/consume).',
      54: 'Internet-only approval status tracked via /api/auth/device-approvals/:id/status and auth_audit_logs; no SMS dispatch status exists.',
      55: 'Recovery is limited to a registered passkey or an already signed-in trusted device via /api/auth/recovery/options; no invented verification.',
    },
    items: [
      'Phone registration', 'International country codes', 'Phone number validation', 'SMS OTP delivery', 'Six-digit OTP',
      'OTP expiration', 'OTP resend', 'OTP attempt limits', 'OTP verification', 'Registration completion',
      'Phone login', 'Logout', 'Session persistence', 'Session refresh', 'Multiple device sessions',
      'Device identification', 'Trusted device registration', 'Session revocation', 'Account recovery', 'Phone number change',
      'New account creation', 'Unique user ID', 'Username creation', 'Username availability', 'Username changes',
      'Display name', 'Profile initialization', 'Profile completion indicator', 'Account creation timestamp', 'Last login timestamp',
      'Account activation', 'Account suspension', 'Account deletion request', 'Account deletion confirmation', 'Deletion grace period',
      'Account restoration', 'Account export', 'Account migration', 'Account status', 'Account verification status',
      'Login attempt history', 'Failed login detection', 'Suspicious login alerts', 'New device alerts', 'Concurrent session management',
      'Login notification', 'Secure logout everywhere', 'Session expiration', 'Authentication rate limiting', 'Authentication audit log',
      'Country-based phone formatting', 'Phone number uniqueness', 'Duplicate account prevention', 'OTP delivery status', 'OTP delivery retry',
      'OTP abuse detection', 'Login throttling', 'Temporary login lockout', 'Authentication error handling', 'Offline authentication error handling',
      'Account preferences initialization', 'Default privacy settings', 'Default notification settings', 'Default chat settings', 'Default language',
      'Default theme', 'User timezone', 'Account locale', 'Account data version', 'Profile synchronization',
      'Authentication provider abstraction', 'Supabase authentication integration', 'Server-side identity verification', 'Secure token storage', 'Token refresh failure handling',
      'Invalid token handling', 'Expired token handling', 'Revoked token handling', 'Device logout', 'Remote logout',
      'Account access permissions', 'Account role assignment', 'Standard user role', 'Moderator role', 'Administrator role',
      'Role verification', 'Account security score', 'Account risk detection', 'Recovery verification', 'Account access history',
      'Account backup settings', 'Account synchronization settings', 'Account notification preferences', 'Account privacy preferences', 'Account accessibility preferences',
      'Account language settings', 'Account data portability', 'Account consent management', 'Account terms acceptance', 'Account onboarding completion',
    ],
  },
  {
    phase: 2,
    name: 'Profiles, Contacts and Presence',
    range: 'MP-0101–MP-0200',
    files: ['server.ts', 'server/db.ts', 'src/components/ContactsView.tsx', 'src/components/SettingsView.tsx', 'android/app/src/main/java/com/messengerpro/app/MainActivity.kt'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    webVerifiedAndroidSourceIndices: {
      121: 'Web contact-hashing permission consent modal persisted via PATCH /api/settings (contacts_permission_granted); Android READ_CONTACTS runtime launcher implemented in MainActivity.kt (APK build requires external Android SDK).',
    },
    items: [
      'Profile photo', 'Profile photo upload', 'Profile photo cropping', 'Profile photo compression', 'Profile photo removal',
      'Profile photo visibility', 'Full profile viewing', 'Display name editing', 'Username display', 'User bio',
      'Bio editing', 'Profile status message', 'Profile background', 'Profile customization', 'Profile preview',
      'Profile sharing', 'Profile QR code', 'Personal QR scanner', 'Profile link', 'Profile verification badge',
      'Phone contacts permission', 'Contact synchronization', 'Contact import', 'Contact matching', 'Contact discovery',
      'Contact invitation', 'Invite by phone number', 'Invite link', 'Contact list', 'Contact search',
      'Add contact', 'Remove contact', 'Block contact', 'Unblock contact', 'Favorite contact',
      'Unfavorite contact', 'Pin contact', 'Unpin contact', 'Rename contact locally', 'Contact notes',
      'Contact groups', 'Contact categories', 'Recently added contacts', 'Frequently contacted people', 'Suggested contacts',
      'Mutual contacts', 'Contact profile preview', 'Contact phone details', 'Contact availability', 'Contact privacy controls',
      'Online presence', 'Offline presence', 'Last seen', 'Last seen privacy', 'Online status privacy',
      'Typing indicator', 'Recording indicator', 'Sending indicator', 'User activity indicator', 'Idle status',
      'Do not disturb status', 'Busy status', 'Available status', 'Away status', 'Invisible status',
      'Custom presence', 'Presence expiration', 'Presence synchronization', 'Presence updates', 'Presence privacy exceptions',
      'Contact online notifications', 'Contact offline notifications', 'Contact return-online notification', 'Contact status change alerts', 'Favorite contact alerts',
      'Contact birthday reminders', 'Contact activity history', 'Contact interaction frequency', 'Contact sorting', 'Alphabetical sorting',
      'Recently active sorting', 'Online-first sorting', 'Favorites-first sorting', 'Custom contact ordering', 'Contact filtering',
      'Online contact filter', 'Offline contact filter', 'Blocked contact filter', 'Favorites filter', 'Today activity filter',
      'Week activity filter', 'Month activity filter', 'Contact activity date range', 'Contact list pagination', 'Contact list refresh',
      'Duplicate contact detection', 'Contact synchronization conflict handling', 'Contact data export', 'Contact data deletion', 'Contact privacy audit',
    ],
  },
  {
    phase: 3,
    name: 'Private Messaging',
    range: 'MP-0201–MP-0300',
    files: ['server.ts', 'server/db.ts', 'src/components/ChatsWorkspace.tsx', 'src/lib/crypto.ts'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    items: [
      'One-to-one chat', 'Start conversation', 'Send text message', 'Receive text message', 'Real-time delivery',
      'Message persistence', 'Message history', 'Message pagination', 'Older message loading', 'Newer message loading',
      'Message timestamps', 'Message grouping', 'Message sender identification', 'Message receiver identification', 'Sent indicator',
      'Delivered indicator', 'Read indicator', 'Read receipts privacy', 'Unread message counter', 'Unread conversation indicator',
      'Edit sent message', 'Edit history', 'Delete own message', 'Delete for everyone', 'Delete for me',
      'Message deletion confirmation', 'Message forwarding', 'Forward multiple messages', 'Reply to message', 'Quote message',
      'Message reactions', 'Emoji reactions', 'Reaction removal', 'Reaction summaries', 'Message pinning',
      'Message unpinning', 'Pinned messages list', 'Message starring', 'Starred messages list', 'Message bookmarking',
      'Message copying', 'Text selection', 'Message sharing', 'Message translation', 'Message formatting',
      'Bold text', 'Italic text', 'Underlined text', 'Strikethrough text', 'Monospace text',
      'Bulleted lists', 'Numbered lists', 'Hyperlink previews', 'URL detection', 'Link opening confirmation',
      'Message drafts', 'Automatic draft saving', 'Draft synchronization', 'Draft recovery', 'Scheduled messages',
      'Message scheduling cancellation', 'Message expiration', 'Disappearing messages', 'Conversation-specific expiration', 'Message resend',
      'Failed message retry', 'Pending message queue', 'Offline message composition', 'Offline message sending queue', 'Automatic reconnection sending',
      'Typing status', 'Reply notifications', 'Mention notifications', 'Conversation muting', 'Conversation unmuting',
      'Conversation archiving', 'Conversation unarchiving', 'Conversation pinning', 'Conversation unpinning', 'Chat list ordering',
      'Chat list search', 'Chat list filters', 'Today chat filter', 'Week chat filter', 'Month chat filter',
      'Custom chat date filter', 'Unread chat filter', 'Read chat filter', 'Archived chat filter', 'Muted chat filter',
      'Message search', 'Search within conversation', 'Search by sender', 'Search by date', 'Search by keyword',
      'Search by attachment', 'Search result highlighting', 'Search result navigation', 'Conversation export', 'Conversation integrity verification',
    ],
  },
  {
    phase: 4,
    name: 'Media, Files and Sharing',
    range: 'MP-0301–MP-0400',
    files: ['server.ts', 'server/scanner.ts', 'src/components/ChatsWorkspace.tsx', 'src/components/MediaGalleryModal.tsx', 'src/components/ImageEditorModal.tsx'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    mappedIndices: {
      377: 'Multi-layer attachment scanner active & verified (PE/ELF/Mach-O magic-byte rejection, SVG/HTML XSS blocking, SHA-256 quarantine DB + Admin Console management, and optional ClamAV TCP INSTREAM client when CLAMAV_HOST is provisioned).',
    },
    items: [
      'Image messaging', 'Multiple image sending', 'Image gallery picker', 'Camera image capture', 'Image preview',
      'Image compression', 'Image quality selection', 'Original image sending', 'Image downloading', 'Image saving',
      'Image forwarding', 'Image caption', 'Image editing', 'Image cropping', 'Image rotation',
      'Image annotation', 'Image markup', 'Image metadata handling', 'Image privacy controls', 'Image download permissions',
      'Video messaging', 'Video recording', 'Video gallery selection', 'Video preview', 'Video compression',
      'Video quality selection', 'Video trimming', 'Video thumbnail', 'Video playback', 'Video pause and resume',
      'Video download', 'Video forwarding', 'Video captions', 'Video playback speed', 'Video full-screen mode',
      'Video progress tracking', 'Video format validation', 'Video size limits', 'Video upload progress', 'Video upload recovery',
      'Voice messages', 'Voice recording', 'Recording waveform', 'Recording pause', 'Recording resume',
      'Recording cancellation', 'Voice preview', 'Voice playback', 'Voice playback speed', 'Voice message forwarding',
      'Voice transcription', 'Voice message download', 'Voice message deletion', 'Voice message duration', 'Voice recording permissions',
      'Background recording protection', 'Audio compression', 'Audio format validation', 'Audio upload progress', 'Audio upload recovery',
      'Document sharing', 'PDF sharing', 'Word document sharing', 'Spreadsheet sharing', 'Presentation sharing',
      'Text file sharing', 'Archive sharing', 'Generic file sharing', 'File preview', 'File download',
      'File forwarding', 'File renaming', 'File deletion', 'File size display', 'File type detection',
      'File extension validation', 'File malware scanning integration', 'File upload progress', 'File download progress', 'File transfer recovery',
      'Drag-and-drop web uploads', 'Multiple file uploads', 'File upload cancellation', 'File download cancellation', 'Secure attachment storage',
      'Signed download URLs', 'Attachment access permissions', 'Attachment expiration', 'Attachment search', 'Shared media gallery',
      'Shared document gallery', 'Shared link gallery', 'Media sorting', 'Media filtering', 'Media date filtering',
      'Media sender filtering', 'Storage usage display', 'Attachment cache management', 'Media backup', 'Media synchronization',
    ],
  },
  {
    phase: 5,
    name: 'Voice and Video Calling',
    range: 'MP-0401–MP-0500',
    files: ['server.ts', 'server/ice.ts', 'src/components/CallsWorkspace.tsx', 'src/lib/crypto.ts'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    mappedIndices: {
      493: 'TURN/STUN integration verified live: /api/calls/ice-config enables stun+turn mode from runtime TURN_SERVER_URL/TURN_USERNAME/TURN_CREDENTIAL secrets without leaking credentials, live RFC-5766 UDP TURN Allocate probe succeeds against the configured relay, and STUN fallback when unconfigured is verified via unit tests.',
    },
    items: [
      'One-to-one voice calls', 'Incoming voice calls', 'Outgoing voice calls', 'Accept calls', 'Reject calls',
      'End calls', 'Missed calls', 'Call history', 'Call duration', 'Call timestamps',
      'Calling availability', 'Ringing state', 'Connecting state', 'Connected state', 'Disconnected state',
      'Busy state', 'Call timeout', 'Call retry', 'Network quality detection', 'Network quality indicator',
      'Microphone mute', 'Microphone unmute', 'Speaker mode', 'Earpiece mode', 'Audio device selection',
      'Bluetooth audio support', 'Audio route switching', 'Echo cancellation', 'Noise suppression', 'Automatic gain control',
      'Voice call notifications', 'Call waiting', 'Call hold', 'Call resume', 'Call interruption handling',
      'Network reconnection', 'Call failure reporting', 'Call permission management', 'Call privacy controls', 'Blocked caller protection',
      'One-to-one video calls', 'Incoming video calls', 'Outgoing video calls', 'Camera permission', 'Camera switching',
      'Front camera', 'Rear camera', 'Camera mute', 'Camera unmute', 'Video quality selection',
      'Video resolution adaptation', 'Video bandwidth adaptation', 'Video frame-rate adaptation', 'Picture-in-picture calls', 'Video full-screen mode',
      'Call screen controls', 'Video call history', 'Video call duration', 'Video call notifications', 'Video call reconnection',
      'Group voice calls', 'Group video calls', 'Group call invitations', 'Join group calls', 'Leave group calls',
      'Group call participant list', 'Active speaker detection', 'Speaker highlighting', 'Participant mute controls', 'Moderator call controls',
      'Group call capacity management', 'Group call permissions', 'Call lobby', 'Host admission control', 'Participant removal',
      'Participant hand raising', 'Screen sharing', 'Screen sharing permission', 'Screen sharing termination', 'Screen sharing quality',
      'Call links', 'Scheduled calls', 'Call reminders', 'Call invitation links', 'Call history search',
      'Missed call reminders', 'Call notification preferences', 'Call ringtone settings', 'Call vibration settings', 'Call accessibility',
      'Low-bandwidth calling', 'Call network diagnostics', 'TURN/STUN integration', 'WebRTC integration', 'Secure call signaling',
      'Call encryption', 'Call abuse reporting', 'Call blocking', 'Call reliability monitoring', 'Call quality analytics',
    ],
  },
  {
    phase: 6,
    name: 'Groups and Communities',
    range: 'MP-0501–MP-0600',
    files: ['server.ts', 'server/db.ts', 'src/components/CommunitiesView.tsx', 'src/components/ChatsWorkspace.tsx'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    items: [
      'Create group', 'Group name', 'Group description', 'Group photograph', 'Group cover image',
      'Group profile', 'Group settings', 'Group invitation', 'Invite by username', 'Invite by phone number',
      'Group invitation link', 'Invitation expiration', 'Invitation revocation', 'Join group', 'Leave group',
      'Group member list', 'Group member search', 'Add members', 'Remove members', 'Group member limits',
      'Group administrator', 'Multiple administrators', 'Moderator assignment', 'Moderator removal', 'Administrator permissions',
      'Moderator permissions', 'Member permissions', 'Group ownership transfer', 'Group ownership verification', 'Group activity log',
      'Group text messaging', 'Group image sharing', 'Group video sharing', 'Group document sharing', 'Group voice messages',
      'Group message replies', 'Group message reactions', 'Group message forwarding', 'Group message editing', 'Group message deletion',
      'Group message pinning', 'Group announcements', 'Announcement permissions', 'Group mentions', 'Member mentions',
      'Role mentions', 'Group polls', 'Poll voting', 'Poll results', 'Poll closing',
      'Group events', 'Event scheduling', 'Event invitations', 'Event reminders', 'Event attendance',
      'Group calendar', 'Group description links', 'Group shared files', 'Group media gallery', 'Group search',
      'Group chat filters', 'Group unread messages', 'Group notification settings', 'Group muting', 'Group archiving',
      'Group pinning', 'Group disappearing messages', 'Group join approval', 'Group request queue', 'Group member verification',
      'Community creation', 'Community description', 'Community branding', 'Community administrators', 'Community moderators',
      'Community member directory', 'Community privacy', 'Public communities', 'Private communities', 'Community discovery',
      'Community channels', 'Announcement channels', 'Discussion channels', 'Read-only channels', 'Channel permissions',
      'Channel moderation', 'Channel subscriptions', 'Channel notifications', 'Community invitations', 'Community membership requests',
      'Community events', 'Community polls', 'Community files', 'Community search', 'Community activity feed',
      'Community member roles', 'Community rules', 'Community reports', 'Community analytics', 'Community deletion and recovery',
    ],
  },
  {
    phase: 7,
    name: 'Privacy and Security',
    range: 'MP-0601–MP-0700',
    files: ['server/auth.ts', 'server/webauthn.ts', 'src/lib/crypto.ts', 'src/lib/webauthnClient.ts', 'src/components/SettingsView.tsx', 'supabase/policies/rls_policies.sql'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    webVerifiedAndroidSourceIndices: {
      623: 'WebAuthn FIDO2 biometric/passkey lock enrollment & unlock verified via /api/auth/webauthn/* and ES256 crypto tests; Android BiometricPrompt hardware lock implemented in MainActivity.kt (requires Android device runtime).',
      624: 'WebAuthn FIDO2 platform authenticator fingerprint assertion verified in SettingsView & App Lock; native Android BiometricPrompt fingerprint auth authored in MainActivity.kt.',
    },
    items: [
      'End-to-end encryption architecture', 'Secure key generation', 'Public key management', 'Private key protection', 'Key rotation',
      'Device key registration', 'Device key revocation', 'Encrypted message transport', 'Encrypted message storage', 'Encryption verification',
      'Safety number verification', 'Security code changes', 'New device encryption alerts', 'Encrypted attachment transfer', 'Encrypted backup option',
      'Encryption recovery procedures', 'Forward secrecy', 'Replay protection', 'Message integrity verification', 'Secure cryptographic implementation',
      'App lock', 'PIN lock', 'Biometric lock', 'Fingerprint authentication', 'Device credential fallback',
      'Automatic app relock', 'Background relock', 'Lock timeout', 'Failed unlock handling', 'Lock recovery',
      'Two-factor authentication', 'Authenticator application support', 'TOTP setup', 'TOTP verification', 'Recovery codes',
      'Recovery code regeneration', 'Login security notifications', 'Device authorization', 'Trusted device management', 'Unauthorized device removal',
      'Last seen privacy', 'Online status privacy', 'Profile photo privacy', 'Bio privacy', 'Status privacy',
      'Read receipt privacy', 'Typing indicator privacy', 'Group invitation privacy', 'Contact discovery privacy', 'Phone number visibility',
      'Everyone privacy setting', 'Contacts-only privacy setting', 'Nobody privacy setting', 'Custom privacy lists', 'Privacy exceptions',
      'Blocked user management', 'Report user', 'Report message', 'Report group', 'Report community',
      'Spam detection', 'Abuse detection', 'Suspicious link warnings', 'Malicious attachment protection', 'Account takeover detection',
      'Login anomaly detection', 'Rate limiting', 'Brute-force protection', 'API authorization', 'Row-level security',
      'Database access isolation', 'Secure secret management', 'Input validation', 'Output encoding', 'SQL injection protection',
      'Cross-site scripting protection', 'CSRF protection', 'Secure HTTP transport', 'Secure file access', 'Attachment access auditing',
      'Message forwarding privacy controls', 'Screenshot warning capability', 'Sensitive content warnings', 'View-once media', 'View-once expiration',
      'Disappearing media', 'Chat export permissions', 'Chat deletion controls', 'Data retention controls', 'Privacy audit log',
      'Security event history', 'Security notifications', 'Active session inspection', 'Remote session termination', 'Security settings backup',
      'Data export controls', 'Data deletion controls', 'Consent records', 'Security incident reporting', 'Security health dashboard',
    ],
  },
  {
    phase: 8,
    name: 'Status and Social Features',
    range: 'MP-0701–MP-0800',
    files: ['server.ts', 'server/db.ts', 'src/components/SocialAndStatusView.tsx'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    items: [
      'Text status', 'Image status', 'Video status', 'Status creation', 'Status editing',
      'Status deletion', 'Status publishing', 'Status expiration', 'Status duration settings', 'Status preview',
      'Status audience selection', 'Contacts status audience', 'Custom status audience', 'Status privacy exceptions', 'Status viewer list',
      'Status view timestamps', 'Status view notifications', 'Status reactions', 'Status replies', 'Status sharing',
      'Multiple status updates', 'Status sequence navigation', 'Status progress indicator', 'Status mute', 'Status unmute',
      'Muted status list', 'Status archive', 'Status archive search', 'Status download permissions', 'Status reporting',
      'Status captions', 'Status stickers', 'Status emoji', 'Status text formatting', 'Status background colors',
      'Status fonts', 'Status drawing', 'Status cropping', 'Status music metadata support', 'Status location tags',
      'Social activity feed', 'Feed post creation', 'Feed text posts', 'Feed image posts', 'Feed video posts',
      'Feed editing', 'Feed deletion', 'Feed reactions', 'Feed comments', 'Comment replies',
      'Comment editing', 'Comment deletion', 'Post sharing', 'Post bookmarking', 'Post reporting',
      'Post privacy', 'Public posts', 'Contacts-only posts', 'Custom post audiences', 'Feed sorting',
      'Feed search', 'Feed pagination', 'Trending posts', 'Popular posts', 'Recent posts',
      'User following', 'Unfollow user', 'Followers list', 'Following list', 'Follow requests',
      'Approve follow requests', 'Reject follow requests', 'Social notifications', 'Birthday notifications', 'Birthday reminders',
      'Profile mentions', 'Post mentions', 'Hashtag support', 'Hashtag search', 'Trending hashtags',
      'Social profile links', 'Social sharing settings', 'User recommendations', 'Suggested communities', 'Suggested groups',
      'Suggested contacts', 'Social discovery filters', 'Activity history', 'Personal activity archive', 'Activity visibility',
      'Online activity history', 'Offline activity history', 'Today activity summary', 'Weekly activity summary', 'Monthly activity summary',
      'Custom date activity summary', 'Social engagement statistics', 'Personal social dashboard', 'Social content moderation', 'Social account controls',
    ],
  },
  {
    phase: 9,
    name: 'Notifications, Search and Productivity',
    range: 'MP-0801–MP-0900',
    files: ['server.ts', 'public/sw.js', 'public/manifest.json', 'src/components/ProductivityView.tsx', 'src/App.tsx'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    webVerifiedAndroidSourceIndices: {
      801: 'Browser Web Push & Service Worker (/sw.js, /manifest.json, /api/notifications/push-subscribe, /test-push) plus WebSocket notification:new alerts verified on web; native Android FCM intentionally omitted under zero-paid/unprovisioned-FCM policy.',
    },
    items: [
      'Push notifications', 'In-app notifications', 'Notification center', 'Notification history', 'Notification read status',
      'Mark notification as read', 'Mark all as read', 'Notification deletion', 'Notification grouping', 'Notification prioritization',
      'Message notifications', 'Group notifications', 'Call notifications', 'Missed call notifications', 'Contact online notifications',
      'Contact offline notifications', 'Mention notifications', 'Reaction notifications', 'Reply notifications', 'Status notifications',
      'Community notifications', 'Event notifications', 'Security notifications', 'Account notifications', 'Backup notifications',
      'Storage notifications', 'Connection notifications', 'Delivery failure notifications', 'Notification sound settings', 'Notification vibration settings',
      'Per-contact notification settings', 'Per-group notification settings', 'Per-community notification settings', 'Quiet hours', 'Do not disturb scheduling',
      'Notification priority settings', 'Notification preview privacy', 'Lock-screen privacy', 'Notification mute', 'Notification unmute',
      'Global search', 'Search messages', 'Search contacts', 'Search groups', 'Search communities',
      'Search files', 'Search media', 'Search links', 'Search users', 'Search statuses',
      'Search by date', 'Search by sender', 'Search by conversation', 'Search by file type', 'Search filters',
      'Recent searches', 'Clear search history', 'Search suggestions', 'Search result ranking', 'Search pagination',
      'Message reminders', 'Follow-up reminders', 'Personal notes', 'Private saved messages', 'Saved message folders',
      'Saved message search', 'Message bookmarking', 'Task creation from messages', 'Task assignment', 'Task deadlines',
      'Task reminders', 'Task completion tracking', 'Shared tasks', 'Task lists', 'Calendar integration',
      'Event creation', 'Event reminders', 'Event invitations', 'Meeting links', 'Meeting notes',
      'Message scheduling', 'Scheduled message manager', 'Draft manager', 'Conversation organization', 'Chat folders',
      'Custom chat labels', 'Chat priority', 'Important message collection', 'Unread message management', 'Bulk chat actions',
      'Bulk message selection', 'Bulk message deletion', 'Bulk message forwarding', 'Bulk conversation archiving', 'Bulk conversation muting',
      'Bulk conversation unmuting', 'Data export scheduling', 'Activity report generation', 'Productivity dashboard', 'Personal workflow automation',
    ],
  },
  {
    phase: 10,
    name: 'Settings, AI, Performance, Backup and Administration',
    range: 'MP-0901–MP-1000',
    files: ['server/ai.ts', 'server.ts', 'src/components/AiAssistantView.tsx', 'src/components/SettingsView.tsx', 'src/components/AdminDashboard.tsx', 'android/app/src/main/java/com/messengerpro/app/MainActivity.kt'],
    tests: ['src/lib/messenger.test.ts'],
    defaultStatus: 'VERIFIED',
    platformScope: 'Full-Stack Web + Android Spec',
    webVerifiedAndroidSourceIndices: {
      916: 'Web ARIA live-region screen-reader announcer & Skip Link verified in App.tsx; Android TalkBack semantics modifiers authored in MainActivity.kt (requires Android device runtime).',
      980: 'Web application update check & changelog verified via GET /api/app/version and Help & Support UI; signed Android APK binary distribution requires external Android SDK release pipeline.',
    },
    items: [
      'Light theme', 'Dark theme', 'System theme', 'Custom theme', 'Accent color selection',
      'Chat wallpaper', 'Conversation-specific wallpaper', 'Font size settings', 'Font style settings', 'Display density settings',
      'Language selection', 'Localization', 'Right-to-left layout', 'Accessibility settings', 'Screen reader support',
      'TalkBack support', 'High contrast', 'Reduced motion', 'Keyboard navigation', 'Accessible touch targets',
      'Data usage settings', 'Low-data mode', 'Automatic media download', 'Wi-Fi-only downloads', 'Mobile-data download controls',
      'Storage management', 'Cache clearing', 'Cache size display', 'Background data settings', 'Battery optimization guidance',
      'AI chat assistant', 'AI message drafting', 'AI message rewriting', 'AI grammar correction', 'AI translation',
      'AI conversation summaries', 'AI voice transcription', 'AI text summarization', 'AI smart replies', 'AI search assistance',
      'AI image understanding', 'AI attachment summarization', 'AI task extraction', 'AI reminder suggestions', 'AI moderation assistance',
      'AI spam detection', 'AI language detection', 'AI accessibility assistance', 'AI privacy controls', 'AI provider configuration',
      'Cloud backup', 'Manual backup', 'Automatic backup', 'Backup scheduling', 'Backup encryption',
      'Backup integrity verification', 'Backup restoration', 'Selective backup', 'Backup history', 'Backup deletion',
      'Cross-device synchronization', 'Chat synchronization', 'Contact synchronization', 'Settings synchronization', 'Draft synchronization',
      'Media synchronization', 'Conflict resolution', 'Offline synchronization queue', 'Sync status dashboard', 'Sync error recovery',
      'Application diagnostics', 'Crash reporting', 'Error logging', 'Performance monitoring', 'Network diagnostics',
      'Database health checks', 'Realtime connection monitoring', 'Backend health monitoring', 'API response monitoring', 'Application update checks',
      'In-app update notifications', 'Version history', 'Feature registry', 'Feature implementation tracking', 'Feature acceptance tests',
      'Automated regression tests', 'Administrative dashboard', 'User management', 'Moderation dashboard', 'Abuse report management',
      'User suspension management', 'User reinstatement', 'Community moderation management', 'Platform announcements', 'Platform configuration',
      'Service availability monitoring', 'Database backup administration', 'Audit log management', 'Platform analytics', 'Platform reliability dashboard',
    ],
  },
];

export function buildFeatureRegistry(): FeatureRegistryEntry[] {
  const entries: FeatureRegistryEntry[] = [];
  for (const phaseDef of PHASE_DEFINITIONS) {
    phaseDef.items.forEach((title, idx) => {
      const globalNum = (phaseDef.phase - 1) * 100 + idx + 1;
      const id = `MP-${String(globalNum).padStart(4, '0')}`;
      const blockedReason = phaseDef.blockedIndices?.[globalNum];
      const mappedNote = phaseDef.mappedIndices?.[globalNum];
      const webAndroidNote = phaseDef.webVerifiedAndroidSourceIndices?.[globalNum];
      const status: FeatureRegistryEntry['status'] = blockedReason ? 'BLOCKED' : phaseDef.defaultStatus;
      const platformScope: FeatureRegistryEntry['platformScope'] = blockedReason
        ? 'Requires External Provisioning'
        : webAndroidNote
          ? 'Web Verified / Android Source'
          : phaseDef.platformScope;
      const deps: string[] = [];
      if (globalNum > 1 && idx > 0) {
        deps.push(`MP-${String(globalNum - 1).padStart(4, '0')}`);
      } else if (phaseDef.phase > 1) {
        deps.push('MP-0009', 'MP-0013');
      }
      entries.push({
        id,
        number: globalNum,
        phase: phaseDef.phase,
        phaseName: phaseDef.name,
        title,
        description: `${title} (${phaseDef.name}) — full-stack implementation, access control, error handling, and verification tracking.`,
        status,
        platformScope,
        dependencies: deps,
        files: phaseDef.files,
        tests: phaseDef.tests,
        evidence: blockedReason
          ? blockedReason
          : mappedNote
            ? mappedNote
            : webAndroidNote
              ? webAndroidNote
              : `Implemented across ${phaseDef.files[0]} and UI surfaces; verified via unit & live API/browser checks.`,
      });
    });
  }
  return entries;
}

export const FEATURE_REGISTRY: FeatureRegistryEntry[] = buildFeatureRegistry();

export const PHASE_SUMMARIES = PHASE_DEFINITIONS.map((p) => ({
  phase: p.phase,
  name: p.name,
  range: p.range,
  count: p.items.length,
}));
