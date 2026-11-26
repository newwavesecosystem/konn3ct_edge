"use client";

import React from "react";
import { useMeeting } from "@/lib/meeting-context";
import { isSystemParticipant, getVisibleHumanParticipants } from "@/lib/participants";
import { toast } from "sonner";
import { Avatar } from "@/components/ui/Avatar";
import { cn } from "@/lib/utils";

import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Hand,
  MonitorUp,
  MoreHorizontal,
  Check,
  X,
  UserMinus,
  Smartphone,
  Shield,
  ShieldOff,
  Lock,
  Unlock,
  MessageSquareOff,
  VideoOff as VideoOffIcon,
  Search
} from "lucide-react";
import type { Participant } from "@/lib/types/meeting";

const roleLabel: Record<string, string> = {
  host: "Host",
  "co-host": "Co-host",
  presenter: "Presenter",
  attendee: "Attendee",
  guest: "Guest",
};

const roleColor: Record<string, string> = {
  host: "text-yellow-400 bg-yellow-400/10",
  "co-host": "text-blue-400 bg-blue-400/10",
  presenter: "text-purple-400 bg-purple-400/10",
};

const sortAlphabetically = <T extends { name?: string }>(list: T[]): T[] =>
  [...list].sort((a, b) =>
    (a.name || "").trim().localeCompare((b.name || "").trim(), undefined, {
      sensitivity: "base",
    })
  );

const sortRaisedHandsChronologically = (list: Participant[]): Participant[] =>
  [...list].sort((a, b) => {
    const aTime = typeof a.handRaisedAt === "number" ? a.handRaisedAt : Number.MAX_SAFE_INTEGER;
    const bTime = typeof b.handRaisedAt === "number" ? b.handRaisedAt : Number.MAX_SAFE_INTEGER;
    if (aTime !== bTime) return aTime - bTime;
    return (a.name || "").trim().localeCompare((b.name || "").trim(), undefined, {
      sensitivity: "base",
    });
  });

export type ParticipantFilter = 'all' | 'muted' | 'unmuted' | 'raised-hands' | 'screen-sharing';

export function ParticipantsPanel() {
  const {
    participants: allParticipants,
    currentUser,
    waitingUsers,
    admitUser,
    denyUser,
    admitAllUsers,
    denyAllUsers,
    totalParticipantCount,
    isLargeRoomRosterTruncated,
    queriedParticipants,
    queryParticipants,
    lowerHand,
    lowerAllHands,
  } = useMeeting();
  const [searchQuery, setSearchQuery] = React.useState("");
  const [activeFilter, setActiveFilter] = React.useState<ParticipantFilter>("all");

  React.useEffect(() => {
    if (!isLargeRoomRosterTruncated && !searchQuery.trim()) return;
    const timer = setTimeout(() => {
      queryParticipants(searchQuery, 0, 100);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, isLargeRoomRosterTruncated, queryParticipants]);

  const effectiveSourceParticipants = (isLargeRoomRosterTruncated && searchQuery.trim() && queriedParticipants)
    ? queriedParticipants
    : allParticipants;
  const baseParticipants = effectiveSourceParticipants.filter(p => !isSystemParticipant(p));
  if (false) {

  const baseParticipantsUnused = allParticipants.filter(p => !isSystemParticipant(p));
  }

  const searchFiltered = baseParticipants.filter(p => 
    (p.name || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  const filterCounts = {
    all: searchFiltered.length,
    muted: searchFiltered.filter(p => p.isMuted).length,
    unmuted: searchFiltered.filter(p => !p.isMuted).length,
    'raised-hands': searchFiltered.filter(p => p.isHandRaised).length,
    'screen-sharing': searchFiltered.filter(p => p.isScreenSharing).length,
  };

  const participants = searchFiltered.filter(p => {
    if (activeFilter === 'muted') return p.isMuted;
    if (activeFilter === 'unmuted') return !p.isMuted;
    if (activeFilter === 'raised-hands') return p.isHandRaised;
    if (activeFilter === 'screen-sharing') return p.isScreenSharing;
    return true;
  });

  const raisedHands = sortRaisedHandsChronologically(
    participants.filter((p) => p.isHandRaised)
  );
  const handOrderMap = new Map<string, number>();
  raisedHands.forEach((p, idx) => handOrderMap.set(p.id, idx + 1));

  const nonRaisedParticipants = participants.filter((p) => !p.isHandRaised);
  const hosts = sortAlphabetically(
    nonRaisedParticipants.filter((p) => p.role === "host" || p.role === "co-host")
  );
  const presenters = sortAlphabetically(
    nonRaisedParticipants.filter((p) => p.role === "presenter")
  );
  const attendees = sortAlphabetically(
    nonRaisedParticipants.filter((p) => p.role === "attendee" || p.role === "guest")
  );
  const sortedWaitingUsers = sortAlphabetically(waitingUsers);
  const canLowerHands = currentUser.role === 'host' || currentUser.role === 'co-host';
  
  const totalVisibleParticipants = raisedHands.length + hosts.length + presenters.length + attendees.length;

  const filterOptions: { id: ParticipantFilter; label: string; icon?: React.ReactNode }[] = [
    { id: 'all', label: 'All' },
    { id: 'muted', label: 'Muted', icon: <MicOff className="w-3.5 h-3.5" /> },
    { id: 'unmuted', label: 'Unmuted', icon: <Mic className="w-3.5 h-3.5" /> },
    { id: 'raised-hands', label: 'Raised hands', icon: <Hand className="w-3.5 h-3.5 text-yellow-400" /> },
    { id: 'screen-sharing', label: 'Screen-sharing', icon: <MonitorUp className="w-3.5 h-3.5 text-blue-400" /> },
  ];

  return (
    <div className="flex flex-col h-full">
      <div
        className="px-4 py-3 flex flex-col gap-2.5"
        style={{ borderBottom: "1px solid var(--mt-border)" }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold" style={{ color: "var(--mt-text)" }}>
            Participants{" "}
            <span style={{ color: "var(--mt-text-faint)" }} className="font-normal">
              ({isLargeRoomRosterTruncated ? Math.max(totalParticipantCount, totalVisibleParticipants) : totalVisibleParticipants})
            </span>
          </h3>
        </div>
        
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4" style={{ color: "var(--mt-text-muted)" }} />
          <input
            type="text"
            placeholder="Search participants..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg text-sm outline-none transition-colors"
            style={{ 
              backgroundColor: "var(--mt-bg-input)", 
              color: "var(--mt-text)",
              border: "1px solid var(--mt-border)"
            }}
          />
        </div>

        {/* Filter categories */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          {filterOptions.map((tab) => {
            const isActive = activeFilter === tab.id;
            const count = filterCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium shrink-0 transition-all border",
                  isActive
                    ? "bg-brand-green/15 text-brand-green border-brand-green/30 shadow-sm"
                    : "border-transparent hover:bg-white/5"
                )}
                style={
                  !isActive
                    ? { color: "var(--mt-text-muted)", backgroundColor: "var(--mt-bg-input)" }
                    : undefined
                }
              >
                {tab.icon}
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "text-[10px] px-1.5 py-0.5 rounded-full leading-none",
                    isActive
                      ? "bg-brand-green/25 text-brand-green font-semibold"
                      : "opacity-70 bg-black/10 dark:bg-white/10"
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto meeting-scrollbar">
        {isLargeRoomRosterTruncated && (
          <div className="mx-3 mt-2 px-3 py-2 rounded-lg bg-brand-green/10 border border-brand-green/20 text-[11px] text-[var(--mt-text-secondary)]">
            Showing key speakers &amp; active participants ({totalVisibleParticipants} of {Math.max(totalParticipantCount, totalVisibleParticipants)}). Use the search bar above to find any audience member instantly.
          </div>
        )}
        {currentUser.role === 'host' && waitingUsers.length > 0 && (
          <div className="px-3 py-2">
            <div className="flex items-center justify-between px-1 mb-1">
              <p
                className="text-[11px] uppercase tracking-wider font-semibold"
                style={{ color: "var(--mt-text-faint)" }}
              >
                Waiting Room ({waitingUsers.length})
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => admitAllUsers()}
                  className="text-[10px] px-2 py-0.5 rounded bg-brand-green/10 text-brand-green hover:bg-brand-green/20 transition-colors"
                >
                  Admit All
                </button>
                <button
                  onClick={() => denyAllUsers()}
                  className="text-[10px] px-2 py-0.5 rounded bg-red-500/10 text-red-500 hover:bg-red-500/20 transition-colors"
                >
                  Deny All
                </button>
              </div>
            </div>
            {sortedWaitingUsers.map((u) => (
              <div key={u.userId} className="flex items-center gap-3 px-2 py-2 rounded-xl transition-colors group"
                style={{ backgroundColor: "var(--mt-bg-hover)" }}
              >
                <Avatar
                  fallback={u.name.slice(0, 2).toUpperCase()}
                  alt={u.name}
                  className="w-8 h-8 text-xs"
                />
                <div className="flex-1 min-w-0">
                  <span className="text-sm truncate font-medium" style={{ color: "var(--mt-text-secondary)" }}>
                    {u.name}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button 
                    onClick={() => admitUser(u.userId)}
                    className="p-1.5 rounded-lg text-brand-green bg-brand-green/10 hover:bg-brand-green/20 transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button 
                    onClick={() => denyUser(u.userId)}
                    className="p-1.5 rounded-lg text-red-500 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {totalVisibleParticipants === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center space-y-2 opacity-80">
            <p className="text-sm font-medium" style={{ color: "var(--mt-text)" }}>
              No participants found
            </p>
            <p className="text-xs" style={{ color: "var(--mt-text-faint)" }}>
              {activeFilter !== 'all'
                ? `No participants match the "${filterOptions.find(f => f.id === activeFilter)?.label}" filter.`
                : 'No participants match your search.'}
            </p>
            {activeFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setActiveFilter('all')}
                className="mt-2 text-xs px-3 py-1 rounded-lg bg-brand-green/10 hover:bg-brand-green/20 text-brand-green font-medium transition-colors"
              >
                Show all participants
              </button>
            )}
          </div>
        ) : (
          <>
            {raisedHands.length > 0 && (
              <div className="px-3 py-2" data-testid="raised-hands-section">
                <div className="flex items-center justify-between px-1 mb-1">
                  <p
                    className="text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5"
                    style={{ color: "var(--mt-text-faint)" }}
                  >
                    <Hand className="w-3 h-3 text-yellow-400" />
                    Raised Hands ({raisedHands.length})
                  </p>
                  {canLowerHands && lowerAllHands && (
                    <button
                      type="button"
                      onClick={() => lowerAllHands()}
                      className="text-[10px] px-2 py-0.5 rounded bg-yellow-400/10 text-yellow-500 hover:bg-yellow-400/20 transition-colors font-medium"
                    >
                      Lower All
                    </button>
                  )}
                </div>
                {raisedHands.map((p) => (
                  <ParticipantRow
                    key={p.id}
                    participant={p}
                    isMe={p.id === currentUser.id}
                    handOrder={handOrderMap.get(p.id)}
                    onLowerHand={canLowerHands && lowerHand ? () => lowerHand(p.userId, p.id) : undefined}
                  />
                ))}
              </div>
            )}
            {hosts.length > 0 && (
              <ParticipantGroup
                label="Hosts"
                participants={hosts}
                currentUserId={currentUser.id}
              />
            )}
            {presenters.length > 0 && (
              <ParticipantGroup
                label="Presenters"
                participants={presenters}
                currentUserId={currentUser.id}
              />
            )}
            {attendees.length > 0 && (
              <ParticipantGroup
                label="Attendees"
                participants={attendees}
                currentUserId={currentUser.id}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ParticipantGroup({
  label,
  participants,
  currentUserId,
}: {
  label: string;
  participants: Participant[];
  currentUserId: string;
}) {
  return (
    <div className="px-3 py-2">
      <p
        className="text-[11px] uppercase tracking-wider font-semibold px-1 mb-1"
        style={{ color: "var(--mt-text-faint)" }}
      >
        {label} ({participants.length})
      </p>
      {participants.map((p) => (
        <ParticipantRow
          key={p.id}
          participant={p}
          isMe={p.id === currentUserId}
        />
      ))}
    </div>
  );
}

function ParticipantRow({
  participant,
  isMe,
  handOrder,
  onLowerHand,
}: {
  participant: Participant;
  isMe: boolean;
  handOrder?: number;
  onLowerHand?: () => void;
}) {
  const initials = participant.name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const { 
    currentUser, forceMuteUser, forceVideoOffUser, kickUser, changeUserRole, roomSettings, askToUnmute,
    participantScreenSharePermissions, setParticipantScreenSharePermission, stopParticipantScreenShare, pingParticipant
  } = useMeeting();
  const isSpeaking = participant.isSpeaking;
  const isHost = currentUser.role === 'host' || currentUser.role === 'co-host';
  const canManage = isHost && !isMe && participant.role !== 'host';
  const canMakeCoHost = currentUser.role === 'host' && !isMe && participant.role !== 'host';
  const [showMenu, setShowMenu] = React.useState(false);

  return (
    <div className="flex items-center gap-3 px-2 py-2 rounded-xl transition-colors group"
      style={{ cursor: "default" }}
      onMouseEnter={(e) => e.currentTarget.style.backgroundColor = "var(--mt-bg-hover)"}
      onMouseLeave={(e) => e.currentTarget.style.backgroundColor = "transparent"}
    >
      <div className="relative">
        <Avatar
          fallback={initials}
          alt={participant.name}
          className={cn(
            "w-8 h-8 text-xs transition-shadow duration-200",
            isSpeaking && "ring-2 ring-brand-green ring-offset-2 ring-offset-transparent"
          )}
        />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-sm truncate font-medium" style={{ color: "var(--mt-text-secondary)" }}>
            {participant.name}
          </span>
          {isMe && (
            <span className="text-[10px]" style={{ color: "var(--mt-text-faint)" }}>(You)</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 mt-0.5">
          {roleColor[participant.role] && (
            <span
              className={cn(
                "text-[10px] font-medium px-1.5 py-0.5 rounded-full",
                roleColor[participant.role]
              )}
            >
              {roleLabel[participant.role]}
            </span>
          )}
          {participant.isMobile && (
            <span className="text-[10px] flex items-center gap-0.5" style={{ color: "var(--mt-text-faint)" }} title="Joined from Mobile">
              <Smartphone className="w-3 h-3" />
            </span>
          )}
          {participant.isScreenSharing && (
            <span className="text-[10px] text-blue-400 flex items-center gap-0.5">
              <MonitorUp className="w-3 h-3" />
            </span>
          )}
        </div>
      </div>

      {/* Status icons */}
      <div className="flex items-center gap-1.5 shrink-0">
        {(participant.networkQuality === 'reconnecting' || participant.degradationMode === 'reconnecting') && (
          <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 text-[10px] font-semibold animate-pulse" title="Connection dropped — reconnecting">
            Reconnecting
          </span>
        )}
        {participant.degradationMode === 'transcript_only' && participant.networkQuality !== 'reconnecting' && (
          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-medium" title="Reading live transcripts (audio off due to poor link)">
            Transcript Only
          </span>
        )}
        {participant.networkQuality === 'poor_network' && participant.degradationMode !== 'transcript_only' && (
          <span className="px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-400 text-[10px] font-medium" title="Weak connection">
            Weak Link
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {participant.isHandRaised && (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-yellow-400/15 text-yellow-500 text-[10px] font-semibold"
            title={handOrder ? `Raised hand #${handOrder}` : "Hand raised"}
          >
            <Hand className="w-3 h-3 text-yellow-400" />
            {handOrder !== undefined && <span data-testid={`hand-order-${participant.id}`}>{handOrder}</span>}
          </span>
        )}
        {participant.isHandRaised && onLowerHand && (
          <button
            type="button"
            onClick={onLowerHand}
            title="Lower hand"
            aria-label={`Lower hand for ${participant.name}`}
            className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 hover:bg-yellow-400/20 text-yellow-500 transition-colors"
          >
            Lower
          </button>
        )}
        {participant.isMuted ? (
          <MicOff className="w-3.5 h-3.5 text-red-400/60" />
        ) : (
          <Mic className="w-3.5 h-3.5" style={{ color: "var(--mt-text-faint)" }} />
        )}
        {participant.isCameraOn ? (
          <Video className="w-3.5 h-3.5" style={{ color: "var(--mt-text-faint)" }} />
        ) : (
          <VideoOff className="w-3.5 h-3.5 text-red-400/60" />
        )}
        
        {canManage && (
          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all">
            {canMakeCoHost && participant.role !== 'co-host' && (
              <button 
                onClick={() => changeUserRole(participant.userId, 'co-host')}
                title="Make Co-host"
                className="p-1 rounded-lg hover:bg-blue-500/20 text-blue-400"
              >
                <Shield className="w-3.5 h-3.5" />
              </button>
            )}
            {canMakeCoHost && participant.role === 'co-host' && (
              <button 
                onClick={() => changeUserRole(participant.userId, 'attendee')}
                title="Remove Co-host"
                className="p-1 rounded-lg hover:bg-red-500/20 text-red-400"
              >
                <ShieldOff className="w-3.5 h-3.5" />
              </button>
            )}
            {!participant.isMuted && (
              <button 
                onClick={() => forceMuteUser(participant.userId)}
                title="Mute User"
                className="p-1 rounded-lg hover:bg-white/10"
                style={{ color: "var(--mt-text-faint)" }}
              >
                <MicOff className="w-3.5 h-3.5" />
              </button>
            )}
            {participant.isMuted && roomSettings.micLocked && (
              <button 
                onClick={() => {
                  askToUnmute(participant.userId);
                  toast.success(`Requested ${participant.name} to unmute`);
                }}
                title="Ask to Unmute"
                className="p-1 rounded-lg hover:bg-brand-green/20 text-brand-green"
              >
                <Mic className="w-3.5 h-3.5" />
              </button>
            )}
            {participant.isCameraOn && (
              <button 
                onClick={() => forceVideoOffUser(participant.userId)}
                title="Turn off video"
                className="p-1 rounded-lg hover:bg-white/10"
                style={{ color: "var(--mt-text-faint)" }}
              >
                <VideoOffIcon className="w-3.5 h-3.5" />
              </button>
            )}
            <button 
              onClick={() => kickUser(participant.userId)}
              title="Remove from meeting"
              className="p-1 rounded-lg hover:bg-red-500/20 text-red-400"
            >
              <UserMinus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        
        {isHost && !isMe && participant.role !== 'host' && (
          <div className="relative">
            <button 
              onClick={() => setShowMenu(!showMenu)} 
              className="p-1 rounded-lg hover:bg-white/10 opacity-0 group-hover:opacity-100 transition-all focus:opacity-100" 
              style={{ color: "var(--mt-text-faint)" }}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {showMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowMenu(false)} />
                <div className="absolute right-0 top-full mt-1 w-48 bg-[var(--mt-bg-elevated)] border border-[var(--mt-border)] rounded-md shadow-lg z-50 py-1 flex flex-col text-sm">
                  <button
                    className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)]"
                    onClick={() => { pingParticipant(participant.userId); setShowMenu(false); }}
                  >
                    Ping participant
                  </button>
                  <div className="px-3 py-1.5 text-xs font-semibold text-[var(--mt-text-muted)]">Screen sharing</div>
                  {(() => {
                    const isAllowed = (participant.userId && participantScreenSharePermissions[participant.userId] === 'ALLOW') ||
                                      (participant.id && participantScreenSharePermissions[participant.id] === 'ALLOW');
                    const isBlocked = (participant.userId && participantScreenSharePermissions[participant.userId] === 'BLOCK') ||
                                      (participant.id && participantScreenSharePermissions[participant.id] === 'BLOCK');
                    const targetId = participant.id || participant.userId;

                    return (
                      <>
                        <button
                          className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)] flex items-center justify-between"
                          onClick={() => {
                            const newPerm = isAllowed ? 'DEFAULT' : 'ALLOW';
                            setParticipantScreenSharePermission(targetId, newPerm);
                            setShowMenu(false);
                            if (newPerm === 'ALLOW') {
                              toast.success(`Screen sharing allowed for ${participant.name}`);
                            } else {
                              toast.info(`Screen sharing permission reset for ${participant.name}`);
                            }
                          }}
                        >
                          Allow {isAllowed && <Check className="w-4 h-4 text-brand-green" />}
                        </button>
                        <button
                          className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)] text-red-400 hover:text-red-500 flex items-center justify-between"
                          onClick={() => {
                            const newPerm = isBlocked ? 'DEFAULT' : 'BLOCK';
                            setParticipantScreenSharePermission(targetId, newPerm);
                            setShowMenu(false);
                            if (newPerm === 'BLOCK') {
                              toast.error(`Screen sharing blocked for ${participant.name}`);
                            } else {
                              toast.info(`Screen sharing block removed for ${participant.name}`);
                            }
                          }}
                        >
                          Block {isBlocked && <Check className="w-4 h-4 text-red-500" />}
                        </button>
                      </>
                    );
                  })()}
                  {participant.isScreenSharing && (
                    <>
                      <div className="h-px bg-[var(--mt-border)] my-1" />
                      <button
                        className="w-full text-left px-3 py-1.5 text-red-400 hover:bg-red-500/10 hover:text-red-500"
                        onClick={() => { stopParticipantScreenShare(participant.id || participant.userId); setShowMenu(false); }}
                      >
                        Stop current screen share
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}

      </div>
    </div>
  );
}
