"use client";

import React, { useState, useRef, useEffect } from "react";
import { useMeeting } from "@/lib/meeting-context";
import { cn } from "@/lib/utils";
import { Send, Crown, Shield, User, Paperclip, Smile, Lock, MessageSquare, Copy } from "lucide-react";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import { REACTION_EMOJIS } from "@/lib/mock/meeting";
import { ChatRecipientSelector } from "./ChatRecipientSelector";

const CHAT_EMOJIS = [...REACTION_EMOJIS, "😭", "😍", "😅", "🙏", "👀", "🚀", "💡", "✨", "🎈", "🎵", "☕"];

const roleBadge: Record<string, { icon: React.ReactNode; color: string }> = {
  host: { icon: <Crown className="w-3 h-3" />, color: "text-yellow-400" },
  "co-host": { icon: <Shield className="w-3 h-3" />, color: "text-blue-400" },
  presenter: { icon: <User className="w-3 h-3" />, color: "text-purple-400" },
};

const LinkifiedText = ({ text }: { text: string }) => {
  if (!text) return null;
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);

  return (
    <>
      {parts.map((part, index) => {
        if (part.match(urlRegex)) {
          return (
            <a
              key={index}
              href={part}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-500 hover:underline break-all"
            >
              {part}
            </a>
          );
        }
        
        // Process mentions within the non-url parts
        return (
          <span key={index} className="whitespace-pre-wrap break-words">
            {part.split(/(@\w+)/g).map((subPart, subIndex) => 
              subPart.startsWith("@") ? (
                <span key={subIndex} className="text-brand-green-soft font-semibold">{subPart}</span>
              ) : (
                <span key={subIndex}>{subPart}</span>
              )
            )}
          </span>
        );
      })}
    </>
  );
};

export function resolveAttachmentFilename(fileUrl: string, content?: string): string {
  if (content) {
    const sharedMatch = content.match(/^Shared a file:\s*(.+)$/i);
    if (sharedMatch && sharedMatch[1].trim()) {
      return sharedMatch[1].trim();
    }
  }
  if (fileUrl.startsWith("data:image/")) {
    const mimeMatch = fileUrl.match(/^data:image\/([a-zA-Z0-9+]+);/);
    const ext = mimeMatch?.[1] === "png" ? "png" : "jpg";
    return `konn3ct-group-photo.${ext}`;
  }
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://localhost";
    const parsed = new URL(fileUrl, base);
    const rawName = decodeURIComponent(parsed.pathname.split("/").pop() || "");
    const stripped = rawName.replace(/^[0-9a-f]{16}_/i, "");
    if (stripped) return stripped;
  } catch {
    // ignore URL parse error
  }
  return "konn3ct-attachment";
}

export async function downloadChatAttachment(fileUrl: string, content?: string): Promise<void> {
  const filename = resolveAttachmentFilename(fileUrl, content);
  let blob: Blob | null = null;

  if (fileUrl.startsWith("data:")) {
    const [header, base64Data] = fileUrl.split(",");
    const mimeMatch = header?.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : "application/octet-stream";
    const binary = atob(base64Data || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    blob = new Blob([bytes], { type: mime });
  } else {
    try {
      const proxyUrl = `/api/download?url=${encodeURIComponent(fileUrl)}&filename=${encodeURIComponent(filename)}`;
      const proxyRes = await fetch(proxyUrl);
      if (proxyRes.ok) {
        blob = await proxyRes.blob();
      }
    } catch {
      // Fall back to direct fetch if proxy is unavailable
    }

    if (!blob) {
      const directRes = await fetch(fileUrl);
      if (!directRes.ok) {
        throw new Error("Failed to download file");
      }
      blob = await directRes.blob();
    }
  }

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

export function ChatPanel() {
  const { chatMessages, sendMessage, currentUser, participants, roomSettings, markChatMessageRendered, clearChat } = useMeeting();
  
  const ChatMessageRenderTracker = ({ messageId, status }: { messageId: string, status?: string }) => {
    useEffect(() => {
      if (status !== 'rendered' && status !== 'timed-out' && status !== 'failed') {
        // Mark as rendered on the next tick to ensure DOM insertion is complete
        setTimeout(() => markChatMessageRendered(messageId), 0);
      }
    }, [messageId, status]);
    return null;
  };

  const [input, setInput] = useState("");
  const [targetUserId, setTargetUserId] = useState<string>("everyone");
  const [isUploading, setIsUploading] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const emojiPickerRef = useRef<HTMLDivElement>(null);

  const isHost = currentUser.role === 'host' || currentUser.role === 'co-host';
  const isChatLocked = roomSettings?.chatLocked && !isHost;

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showEmojiPicker]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  const handleSend = () => {
    if (isChatLocked) {
      toast.error("Chat is locked by the host.");
      return;
    }
    const trimmed = input.trim();
    if (!trimmed) return;
    sendMessage(trimmed, targetUserId !== "everyone" ? targetUserId : undefined);
    setInput("");
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isChatLocked) return;
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1073741824) { // 1GB
      toast.error("File exceeds 1GB limit.");
      return;
    }

    try {
      setIsUploading(true);
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentType: file.type, fileSize: file.size })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      await fetch(data.presignedUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type, "x-amz-acl": "public-read" },
        body: file,
      });

      sendMessage(`Shared a file: ${file.name}`, targetUserId !== "everyone" ? targetUserId : undefined, data.publicUrl);
    } catch (err: any) {
      toast.error(err.message || "Failed to upload file");
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const insertEmoji = (emoji: string) => {
    setInput(prev => prev + emoji);
    setShowEmojiPicker(false);
  };

  const formatTime = (ts: string) => {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  const handleDownloadAttachment = async (fileUrl: string, content?: string) => {
    try {
      await downloadChatAttachment(fileUrl, content);
    } catch (err: any) {
      toast.error(err?.message || "Failed to download attachment");
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: "1px solid var(--mt-border)" }}>
        <h3 className="text-sm font-semibold" style={{ color: "var(--mt-text)" }}>Chat</h3>
        {(currentUser.role === 'host' || currentUser.role === 'co-host') && (
          <button 
            onClick={() => {
              if (window.confirm("Are you sure you want to clear the chat for everyone?")) {
                clearChat();
              }
            }}
            className="text-xs text-red-500 hover:text-red-600 transition-colors"
          >
            Clear Chat
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 no-scrollbar">
        {chatMessages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <MessageSquare className="w-10 h-10 mb-3" style={{ color: "var(--mt-text-whisper)" }} />
            <p className="text-sm" style={{ color: "var(--mt-text-faint)" }}>No messages yet</p>
            <p className="text-xs mt-1" style={{ color: "var(--mt-text-ghost)" }}>Start the conversation!</p>
          </div>
        )}
        {chatMessages.map((msg, index) => {
          const prevMsg = index > 0 ? chatMessages[index - 1] : null;
          const msgDate = new Date(msg.timestamp).toLocaleDateString();
          const prevDate = prevMsg ? new Date(prevMsg.timestamp).toLocaleDateString() : null;
          const showDate = msgDate !== prevDate;
          const isAI = msg.senderName && (msg.senderName.includes("Konn3ct AI") || msg.senderName.includes("AI"));

          const dateDivider = showDate && (
            <div className="flex justify-center my-4 w-full">
              <span
                className="text-[10px] font-medium px-3 py-1 rounded-full shadow-sm"
                style={{
                  color: "var(--mt-text-muted)",
                  backgroundColor: "var(--mt-bg-control)",
                  border: "1px solid var(--mt-border)",
                }}
              >
                {new Date(msg.timestamp).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
            </div>
          );

          if (msg.isSystem) {
            return (
              <React.Fragment key={msg.id}>
                {dateDivider}
                <div className="flex justify-center">
                  <span
                    className="text-[11px] px-3 py-1 rounded-full"
                    style={{
                      color: "var(--mt-text-faint)",
                      backgroundColor: "var(--mt-bg-control)",
                    }}
                  >
                    {msg.content}
                  </span>
                </div>
              </React.Fragment>
            );
          }
          
          const isMe = msg.senderId === currentUser.id;
          const badge = roleBadge[msg.senderRole];
          return (
            <React.Fragment key={msg.id}>
              {dateDivider}
              <ChatMessageRenderTracker messageId={msg.id} status={msg.lifecycleState} />
              <div
                className={cn("flex flex-col gap-0.5", isMe && "items-end")}
              >
                <div className="flex items-center gap-1.5">
                  {badge && <span className={badge.color}>{badge.icon}</span>}
                  <span className="text-[11px] font-medium" style={{ color: "var(--mt-text-muted)" }}>
                    {isMe ? "You" : msg.senderName}
                  </span>
                  {msg.isPrivate && (
                    <span className="flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full bg-red-500/20 text-red-400 font-medium">
                      <Lock className="w-2.5 h-2.5" /> {isMe && msg.targetUserId ? `Private to ${participants.find(p => p.id === msg.targetUserId || p.userId === msg.targetUserId)?.name || "Direct"}` : "Private"}
                    </span>
                  )}
                  <span className="text-[10px]" style={{ color: "var(--mt-text-ghost)" }}>
                    {formatTime(msg.timestamp)}
                  </span>
                </div>
                <div
                  className={cn(
                    "max-w-[85%] px-3 py-2 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap",
                    isMe
                      ? "bg-brand-green/80 text-white rounded-br-md"
                      : "rounded-bl-md"
                  )}
                  style={!isMe ? {
                    backgroundColor: "var(--mt-bg-control)",
                    color: "var(--mt-text-secondary)",
                  } : undefined}
                >
                  {isAI ? (
                    <div className="flex flex-col gap-2">
                      <div className="prose prose-invert max-w-none text-sm prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5">
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      </div>
                      <div className="flex justify-end pt-1 mt-1 border-t border-white/10">
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(msg.content);
                            toast.success("Copied to clipboard");
                          }}
                          className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium opacity-70 hover:opacity-100 hover:bg-white/10 transition-colors"
                        >
                          <Copy className="w-3 h-3" /> Copy
                        </button>
                      </div>
                    </div>
                  ) : (
                    <LinkifiedText text={msg.content} />
                  )}
                  
                  {msg.fileUrl && (
                    <div className="mt-2 pt-2" style={{ borderTop: "1px solid var(--mt-border)" }}>
                      {msg.fileUrl.startsWith("data:image/") || msg.fileUrl.match(/\.(jpeg|jpg|gif|png|webp)$/i) ? (
                        <div className="flex flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDownloadAttachment(msg.fileUrl!, msg.content)}
                            className="block text-left cursor-pointer"
                            title="Save Photo"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={msg.fileUrl} alt="attachment" className="max-w-full rounded-lg max-h-48 object-cover border border-white/10" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadAttachment(msg.fileUrl!, msg.content)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold underline opacity-90 hover:opacity-100 w-fit cursor-pointer"
                          >
                            <Paperclip className="w-3 h-3" /> Save Photo
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleDownloadAttachment(msg.fileUrl!, msg.content)}
                          className="flex items-center gap-1.5 text-xs underline opacity-80 hover:opacity-100 cursor-pointer"
                        >
                          <Paperclip className="w-3.5 h-3.5" /> Download File
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </React.Fragment>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div className="p-3" style={{ borderTop: "1px solid var(--mt-border)" }}>
        <div className="mb-2 flex items-center justify-between">
          <ChatRecipientSelector
            targetUserId={targetUserId}
            onSelectTarget={setTargetUserId}
            participants={participants}
            currentUserId={currentUser.id}
            disabled={isChatLocked}
          />
        </div>
        <div
          className="flex items-center gap-1.5 rounded-xl px-2 py-1"
          style={{ backgroundColor: "var(--mt-bg-input)", opacity: isChatLocked ? 0.6 : 1 }}
        >
          <input
            type="file"
            className="hidden"
            ref={fileInputRef}
            onChange={handleFileUpload}
            disabled={isChatLocked}
          />
          <button 
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading || isChatLocked}
            className="p-1.5 rounded-lg text-brand-green-soft hover:bg-brand-green/10 disabled:opacity-50 transition-colors shrink-0"
          >
            <Paperclip className="w-4 h-4" />
          </button>
          
          <div className="relative" ref={emojiPickerRef}>
            <button 
              onClick={() => setShowEmojiPicker(!showEmojiPicker)}
              disabled={isChatLocked}
              className="p-1.5 rounded-lg text-brand-green-soft hover:bg-brand-green/10 transition-colors shrink-0 disabled:opacity-50"
            >
              <Smile className="w-4 h-4" />
            </button>
            {showEmojiPicker && (
              <div 
                className="absolute bottom-full mb-2 left-0 w-48 p-2 rounded-xl shadow-lg grid grid-cols-6 gap-1"
                style={{ backgroundColor: "var(--mt-dialog-bg)", border: "1px solid var(--mt-border)" }}
              >
                {CHAT_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    onClick={() => insertEmoji(emoji)}
                    className="text-lg rounded p-1 transition-colors"
                    onMouseEnter={(e) => e.currentTarget.style.backgroundColor = "var(--mt-bg-hover)"}
                    onMouseLeave={(e) => e.currentTarget.style.backgroundColor = "transparent"}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>

          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={isChatLocked ? "Chat locked by host" : isUploading ? "Uploading..." : "Type a message..."}
            disabled={isUploading || isChatLocked}
            rows={1}
            className="flex-1 bg-transparent text-sm py-2 px-1 outline-none min-w-0 resize-none max-h-32 overflow-y-auto"
            style={{ color: "var(--mt-text)" }}
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || isUploading}
            className="p-1.5 rounded-lg bg-brand-green/80 text-white disabled:opacity-30 hover:bg-brand-green transition-colors shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
