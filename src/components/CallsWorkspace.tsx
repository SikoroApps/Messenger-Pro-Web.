import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Hand,
  Link2,
  Mic,
  MicOff,
  MonitorUp,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PictureInPicture2,
  Play,
  RefreshCw,
  Users,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { classifyCallQuality } from '../lib/crypto';
import type { CallLinkRecord, CallRecord, CallSignalPayload, ContactRecord, UserProfile } from '../lib/types';

export interface ActiveCallState {
  callId: string;
  peerId: string;
  peerName: string;
  callType: 'voice' | 'video';
  status: 'ringing' | 'connected';
  isInitiator?: boolean;
}

interface RoomParticipant {
  userId: string;
  displayName: string;
  handRaised: boolean;
}

interface CallsWorkspaceProps {
  currentUser: UserProfile;
  contacts: ContactRecord[];
  activeCall: ActiveCallState | null;
  incomingSignal: CallSignalPayload | null;
  roomParticipants: RoomParticipant[];
  activeRoomId: string | null;
  onStartCall: (peerId: string, peerName: string, callType: 'voice' | 'video') => void;
  onEndCall: (durationSec: number) => void;
  onSendSignal: (payload: Omit<CallSignalPayload, 'fromUserId'>) => void;
  onJoinRoom: (roomId: string) => void;
  onLeaveRoom: (roomId: string) => void;
  onToggleHand: (roomId: string, raised: boolean) => void;
}

export const CallsWorkspace: React.FC<CallsWorkspaceProps> = ({
  currentUser,
  contacts,
  activeCall,
  incomingSignal,
  roomParticipants,
  activeRoomId,
  onStartCall,
  onEndCall,
  onSendSignal,
  onJoinRoom,
  onLeaveRoom,
  onToggleHand,
}) => {
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [callLinks, setCallLinks] = useState<CallLinkRecord[]>([]);
  const [search, setSearch] = useState('');
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [onHold, setOnHold] = useState(false);
  const [peerOnHold, setPeerOnHold] = useState(false);
  const [speakerMode, setSpeakerMode] = useState(true);
  const [screenSharing, setScreenSharing] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [roomTitle, setRoomTitle] = useState('');
  const [handRaised, setHandRaised] = useState(false);
  const [iceState, setIceState] = useState<string>('idle');
  const [iceMode, setIceMode] = useState<'stun-only' | 'stun+turn'>('stun-only');
  const [netStats, setNetStats] = useState<{ rttMs: number; lossPct: number; grade: string; bars: number }>({
    rttMs: 24,
    lossPct: 0,
    grade: 'Excellent',
    bars: 4,
  });

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);

  const loadHistory = async () => {
    try {
      const [callsRes, linksRes, iceRes] = await Promise.all([
        apiFetch<{ calls: CallRecord[] }>('/api/calls'),
        apiFetch<{ links: CallLinkRecord[] }>('/api/calls/links'),
        apiFetch<{ mode?: 'stun-only' | 'stun+turn'; turnConfigured?: boolean }>('/api/calls/ice-config').catch(() => ({
          mode: 'stun-only' as const,
          turnConfigured: false,
        })),
      ]);
      setCalls(callsRes.calls);
      setCallLinks(linksRes.links);
      setIceMode(iceRes.mode === 'stun+turn' || iceRes.turnConfigured ? 'stun+turn' : 'stun-only');
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadHistory();
  }, [activeCall]);

  // Setup RTCPeerConnection + local media when a 1:1 call becomes active
  useEffect(() => {
    if (!activeCall) {
      setElapsedSec(0);
      setOnHold(false);
      setPeerOnHold(false);
      setIceState('idle');
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      pcRef.current?.close();
      pcRef.current = null;
      pendingCandidatesRef.current = [];
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);

    const initWebRtc = async () => {
      let iceServers: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
      try {
        const cfg = await apiFetch<{ iceServers: RTCIceServer[]; mode?: 'stun-only' | 'stun+turn'; turnConfigured?: boolean }>(
          '/api/calls/ice-config'
        );
        if (cfg.iceServers?.length) iceServers = cfg.iceServers;
        setIceMode(cfg.mode === 'stun+turn' || cfg.turnConfigured ? 'stun+turn' : 'stun-only');
      } catch {
        setIceMode('stun-only');
      }

      if (cancelled || typeof RTCPeerConnection === 'undefined') return;
      const pc = new RTCPeerConnection({ iceServers });
      pcRef.current = pc;
      setIceState(pc.iceConnectionState || 'new');

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          onSendSignal({
            callId: activeCall.callId,
            targetUserId: activeCall.peerId,
            signalType: 'ice',
            candidate: ev.candidate.toJSON(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        setIceState(pc.iceConnectionState);
      };

      pc.ontrack = (ev) => {
        if (remoteVideoRef.current && ev.streams[0]) {
          remoteVideoRef.current.srcObject = ev.streams[0];
        }
      };

      if (navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: activeCall.callType === 'video' ? { facingMode } : false,
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          if (localVideoRef.current) localVideoRef.current.srcObject = stream;
          for (const track of stream.getTracks()) {
            pc.addTrack(track, stream);
          }
          setMediaNotice(null);
        } catch {
          setMediaNotice('Camera/microphone hardware unavailable; WebRTC data/signaling active.');
          if (pc.createDataChannel) pc.createDataChannel('messenger-call-control');
        }
      } else if (pc.createDataChannel) {
        pc.createDataChannel('messenger-call-control');
      }

      if (activeCall.isInitiator) {
        try {
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: activeCall.callType === 'video',
          });
          await pc.setLocalDescription(offer);
          onSendSignal({
            callId: activeCall.callId,
            targetUserId: activeCall.peerId,
            signalType: 'offer',
            sdp: offer,
            callType: activeCall.callType,
          });
        } catch {
          // ignore if peer connection closed mid-setup
        }
      }
    };

    initWebRtc();

    const statsInterval = window.setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || !pc.getStats) return;
      try {
        const stats = await pc.getStats();
        let rttMs = 24;
        let lossPct = 0;
        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && typeof report.currentRoundTripTime === 'number') {
            rttMs = Math.round(report.currentRoundTripTime * 1000);
          }
          if (report.type === 'inbound-rtp' && typeof report.packetsLost === 'number' && typeof report.packetsReceived === 'number') {
            const total = report.packetsLost + report.packetsReceived;
            if (total > 0) lossPct = Math.round((report.packetsLost / total) * 1000) / 10;
          }
        });
        const q = classifyCallQuality(rttMs, lossPct);
        setNetStats({ rttMs, lossPct, grade: q.grade, bars: q.bars });
      } catch {
        // ignore
      }
    }, 2500);

    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(statsInterval);
    };
  }, [activeCall?.callId]);

  // Handle incoming WebRTC signaling frames
  useEffect(() => {
    if (!incomingSignal || !activeCall) return;
    const pc = pcRef.current;

    const handleSignal = async () => {
      if (incomingSignal.signalType === 'hold') {
        setPeerOnHold(true);
        return;
      }
      if (incomingSignal.signalType === 'resume') {
        setPeerOnHold(false);
        return;
      }
      if (incomingSignal.signalType === 'hangup') {
        onEndCall(elapsedSec);
        return;
      }
      if (!pc) return;

      try {
        if (incomingSignal.signalType === 'offer' && incomingSignal.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(incomingSignal.sdp));
          for (const cand of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          }
          pendingCandidatesRef.current = [];
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          onSendSignal({
            callId: activeCall.callId,
            targetUserId: incomingSignal.fromUserId,
            signalType: 'answer',
            sdp: answer,
          });
        } else if (incomingSignal.signalType === 'answer' && incomingSignal.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(incomingSignal.sdp));
          for (const cand of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          }
          pendingCandidatesRef.current = [];
        } else if (incomingSignal.signalType === 'ice' && incomingSignal.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(incomingSignal.candidate));
          } else {
            pendingCandidatesRef.current.push(incomingSignal.candidate);
          }
        }
      } catch {
        // Ignore transient negotiation race
      }
    };

    handleSignal();
  }, [incomingSignal]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    streamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next && !onHold;
    });
  };

  const toggleCamera = () => {
    const next = !cameraOff;
    setCameraOff(next);
    streamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = !next && !onHold;
    });
  };

  const toggleHold = () => {
    const next = !onHold;
    setOnHold(next);
    streamRef.current?.getTracks().forEach((t) => {
      t.enabled = !next;
    });
    if (activeCall) {
      onSendSignal({
        callId: activeCall.callId,
        targetUserId: activeCall.peerId,
        signalType: next ? 'hold' : 'resume',
      });
    }
  };

  const switchCamera = async () => {
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextMode);
    if (!navigator.mediaDevices?.getUserMedia || !streamRef.current) return;
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: nextMode } });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;
      const oldTrack = streamRef.current.getVideoTracks()[0];
      if (oldTrack) {
        streamRef.current.removeTrack(oldTrack);
        oldTrack.stop();
      }
      streamRef.current.addTrack(newTrack);
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);
      if (localVideoRef.current) localVideoRef.current.srcObject = streamRef.current;
    } catch {
      setMediaNotice('Only one camera available on this device.');
    }
  };

  const togglePictureInPicture = async () => {
    const el = remoteVideoRef.current || localVideoRef.current;
    if (!el) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && el.requestPictureInPicture) {
        await el.requestPictureInPicture();
      } else {
        setMediaNotice('Picture-in-Picture is unavailable until a video stream is active.');
      }
    } catch {
      setMediaNotice('Picture-in-Picture requires an active video frame.');
    }
  };

  const toggleScreenShare = async () => {
    if (!screenSharing && navigator.mediaDevices?.getDisplayMedia) {
      try {
        const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const screenTrack = display.getVideoTracks()[0];
        if (localVideoRef.current) localVideoRef.current.srcObject = display;
        const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
        if (sender && screenTrack) await sender.replaceTrack(screenTrack);
        setScreenSharing(true);
      } catch {
        setMediaNotice('Screen sharing cancelled or unavailable.');
      }
    } else {
      setScreenSharing(false);
    }
  };

  const createCallLink = async () => {
    const res = await apiFetch<{ link: CallLinkRecord }>('/api/calls/links', {
      method: 'POST',
      body: JSON.stringify({ title: roomTitle.trim() || `${currentUser.display_name}'s Call Room`, call_type: 'video' }),
    });
    const url = `${window.location.origin}/?call=${res.link.id}`;
    setGeneratedLink(url);
    setRoomTitle('');
    await loadHistory();
  };

  const filteredCalls = calls.filter(
    (c) =>
      !search.trim() ||
      c.caller_name.toLowerCase().includes(search.toLowerCase()) ||
      c.peer_name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-white dark:bg-slate-900">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-2xl font-bold">Voice & Video Calls</h1>
              <span className="text-xs font-mono px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300">
                {iceMode === 'stun+turn' ? 'STUN + TURN Relay' : 'STUN Direct (TURN Optional)'}
              </span>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              WebRTC DTLS-SRTP calling over WebSockets, live quality telemetry, screen sharing, and joinable call rooms.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={roomTitle}
              onChange={(e) => setRoomTitle(e.target.value)}
              placeholder="Room title (optional)"
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            />
            <button
              type="button"
              onClick={createCallLink}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Link2 className="w-4 h-4 text-blue-600" />
              <span>Create Call Link</span>
            </button>
          </div>
        </div>

        {generatedLink && (
          <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 flex items-center justify-between gap-3 text-xs">
            <span className="font-mono truncate">{generatedLink}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(generatedLink)}
                className="px-3 py-1.5 bg-blue-600 text-white rounded-lg font-medium"
              >
                Copy Link
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = new URL(generatedLink).searchParams.get('call');
                  if (id) onJoinRoom(id);
                }}
                className="px-3 py-1.5 border border-blue-300 dark:border-blue-700 rounded-lg font-medium"
              >
                Enter Lobby
              </button>
            </div>
          </div>
        )}

        {/* Group Call Room Lobby */}
        {activeRoomId && (
          <div className="p-5 rounded-2xl border border-blue-200 dark:border-blue-900 bg-slate-950 text-white space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-blue-400">GROUP CALL LOBBY · {activeRoomId}</div>
                <h2 className="font-display text-lg font-bold flex items-center gap-2 mt-0.5">
                  <Users className="w-4 h-4 text-blue-400" />
                  <span>Active Participants ({roomParticipants.length})</span>
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const next = !handRaised;
                    setHandRaised(next);
                    onToggleHand(activeRoomId, next);
                  }}
                  className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 ${
                    handRaised ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5" />
                  <span>{handRaised ? 'Lower Hand' : 'Raise Hand'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onLeaveRoom(activeRoomId)}
                  className="min-h-[38px] px-3 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-semibold"
                >
                  Leave Room
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {roomParticipants.map((p) => (
                <div key={p.userId} className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between text-xs">
                  <span className="font-semibold truncate">{p.displayName}</span>
                  {p.handRaised ? (
                    <span className="text-amber-400 font-mono inline-flex items-center gap-1">
                      <Hand className="w-3.5 h-3.5" /> Hand Up
                    </span>
                  ) : (
                    <span className="text-emerald-400 font-mono">Connected</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Active 1:1 WebRTC Call Stage */}
        {activeCall && (
          <div className="rounded-2xl bg-slate-950 text-white p-6 border border-slate-800 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-emerald-400 flex items-center gap-2">
                  <span>
                    DTLS-SRTP Encrypted · ICE: {iceState} · {iceMode === 'stun+turn' ? 'TURN Relay Ready' : 'STUN'}
                  </span>
                  <span>·</span>
                  <span>
                    {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, '0')}
                  </span>
                </div>
                <h2 className="font-display text-xl font-bold mt-1">
                  {activeCall.peerName} {onHold ? '(On Hold)' : peerOnHold ? '(Peer Placed Hold)' : ''}
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono">
                <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 inline-flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {netStats.grade} ({netStats.rttMs}ms · {netStats.lossPct}% loss)
                  </span>
                </span>
                <span className="text-slate-400 uppercase">{activeCall.callType} call</span>
              </div>
            </div>

            {activeCall.callType === 'video' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="relative aspect-video w-full rounded-xl bg-slate-900 border border-slate-800 overflow-hidden flex items-center justify-center">
                  <video ref={localVideoRef} autoPlay playsInline muted className={`w-full h-full object-cover ${cameraOff ? 'hidden' : ''}`} />
                  {(cameraOff || mediaNotice) && (
                    <div className="text-center p-4 text-xs text-slate-400">{mediaNotice || 'Local camera muted'}</div>
                  )}
                  <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/60 text-[10px] font-mono">You</span>
                </div>
                <div className="relative aspect-video w-full rounded-xl bg-slate-900 border border-slate-800 overflow-hidden flex items-center justify-center">
                  <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
                  <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/60 text-[10px] font-mono">
                    {activeCall.peerName} ({iceState})
                  </span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
                className={`min-h-[44px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-2 ${
                  muted ? 'bg-amber-600' : 'bg-slate-800 hover:bg-slate-700'
                }`}
              >
                {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{muted ? 'Unmute' : 'Mute'}</span>
              </button>
              <button
                type="button"
                onClick={() => setSpeakerMode((s) => !s)}
                className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-2"
              >
                <Volume2 className="w-4 h-4" />
                <span>{speakerMode ? 'Speaker' : 'Earpiece'}</span>
              </button>
              <button
                type="button"
                onClick={toggleHold}
                className={`min-h-[44px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-2 ${
                  onHold ? 'bg-amber-600' : 'bg-slate-800 hover:bg-slate-700'
                }`}
              >
                {onHold ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                <span>{onHold ? 'Resume' : 'Hold'}</span>
              </button>
              {activeCall.callType === 'video' && (
                <>
                  <button
                    type="button"
                    onClick={toggleCamera}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-2"
                  >
                    {cameraOff ? <VideoOff className="w-4 h-4" /> : <Video className="w-4 h-4" />}
                    <span>{cameraOff ? 'Camera On' : 'Camera Off'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={switchCamera}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Flip Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={togglePictureInPicture}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-2"
                  >
                    <PictureInPicture2 className="w-4 h-4" />
                    <span>PiP</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={toggleScreenShare}
                className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium inline-flex items-center gap-2"
              >
                <MonitorUp className="w-4 h-4" />
                <span>{screenSharing ? 'Stop Share' : 'Share Screen'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendSignal({
                    callId: activeCall.callId,
                    targetUserId: activeCall.peerId,
                    signalType: 'hangup',
                  });
                  onEndCall(elapsedSec);
                }}
                className="min-h-[44px] px-5 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-semibold inline-flex items-center gap-2"
              >
                <PhoneOff className="w-4 h-4" />
                <span>End Call</span>
              </button>
            </div>
          </div>
        )}

        {/* Quick Dial Contacts */}
        <div className="space-y-3">
          <h2 className="font-display text-sm font-semibold text-slate-700 dark:text-slate-300">Quick Dial</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {contacts.slice(0, 6).map((c) => (
              <div
                key={c.contact_user_id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-sm truncate">{c.display_name}</div>
                  <div className="text-xs text-slate-500 capitalize">{c.presence_status}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onStartCall(c.contact_user_id, c.display_name, 'voice')}
                    aria-label={`Voice call ${c.display_name}`}
                    className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white transition-colors"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onStartCall(c.contact_user_id, c.display_name, 'video')}
                    aria-label={`Video call ${c.display_name}`}
                    className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white transition-colors"
                  >
                    <Video className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Saved Call Links */}
        {callLinks.length > 0 && (
          <div className="space-y-3">
            <h2 className="font-display text-sm font-semibold text-slate-700 dark:text-slate-300">Active Call Links</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {callLinks.map((lnk) => (
                <div key={lnk.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">{lnk.title}</div>
                    <div className="text-slate-500 font-mono truncate">
                      {lnk.id} · Host: {lnk.creator_name || 'Member'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onJoinRoom(lnk.id)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold shrink-0"
                  >
                    Join Room
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Call History */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-sm font-semibold text-slate-700 dark:text-slate-300">Recent Call History</h2>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search call history..."
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
            {filteredCalls.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No call records yet.</div>
            ) : (
              filteredCalls.map((call) => (
                <div key={call.id} className="p-4 flex items-center justify-between gap-4 text-sm">
                  <div className="flex items-center gap-3">
                    {call.status === 'missed' ? (
                      <PhoneMissed className="w-4 h-4 text-red-600" />
                    ) : (
                      <PhoneIncoming className="w-4 h-4 text-emerald-600" />
                    )}
                    <div>
                      <div className="font-semibold">
                        {call.caller_name} → {call.peer_name}
                      </div>
                      <div className="text-xs text-slate-500 font-mono tabular-nums">
                        {call.call_type} · {call.status} · {call.duration_sec}s · {new Date(call.started_at).toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
