import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, MessageCircle, RefreshCw } from "lucide-react";
import type { ChatMessage, Connection, VoiceRecording } from "../../types/chat";
import type { MemberSlot } from "../personas/PersonaDesktop";
import { ChatHeader } from "./ChatHeader";
import { ChatSearchBar } from "./ChatSearchBar";
import { MessageComposer } from "./MessageComposer";
import { MessageRow } from "./MessageRow";
import { formatPartnerStatus } from "./utils/formatLastOnline";

const PersonaDesktop = lazy(() =>
  import("../personas/PersonaDesktop").then((mod) => ({
    default: mod.PersonaDesktop,
  })),
);

export interface ChatViewProps {
  partnerName: string;
  ownName?: string;
  ownSlot?: MemberSlot;
  presence?: { A: boolean; B: boolean };
  partnerFocused?: boolean;
  partnerTyping?: boolean;
  onTypingChange?: (typing: boolean) => void;
  partnerLastSeenAt?: string | null;
  messages: ChatMessage[];
  connection: Connection;
  loading?: boolean;
  error?: string;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  firstUnreadId?: string;
  draft?: string;
  onDraftChange?: (text: string) => void;
  onLoadOlder?: () => void | Promise<void>;
  onSendText: (text: string, replyTo?: string) => Promise<boolean> | boolean;
  onSendVoice?: (
    recording: VoiceRecording,
    replyTo?: string,
  ) => Promise<boolean> | boolean;
  onLoadAudio?: (messageId: string) => Promise<Blob>;
  onRetry?: (id: string) => void;
  onDiscardFailed?: (id: string) => void;
  onCopyFailed?: (id: string) => void | Promise<void>;
  onVisibleMessage?: (seq: number) => void;
  onRefresh?: () => void;
  onSettings: () => void;
  onLock: () => void;
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

function dateKey(date: Date) {
  return [date.getFullYear(), date.getMonth(), date.getDate()].join("-");
}

function dayLabel(date: Date) {
  const today = new Date();
  if (dateKey(date) === dateKey(today)) return "Today";
  today.setDate(today.getDate() - 1);
  if (dateKey(date) === dateKey(today)) return "Yesterday";
  return dayFormat.format(date);
}

export function ChatView({
  partnerName,
  ownName,
  ownSlot,
  presence,
  partnerFocused,
  partnerTyping = false,
  onTypingChange,
  partnerLastSeenAt,
  messages,
  connection,
  loading,
  error,
  hasOlder,
  loadingOlder,
  firstUnreadId,
  draft,
  onDraftChange,
  onLoadOlder,
  onSendText,
  onSendVoice,
  onLoadAudio,
  onRetry,
  onDiscardFailed,
  onCopyFailed,
  onVisibleMessage,
  onRefresh,
  onSettings,
  onLock,
}: ChatViewProps) {
  const [localDraft, setLocalDraft] = useState(draft ?? "");
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [newCount, setNewCount] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [typing, setTyping] = useState(false);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? 0);
      setLayoutWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    });
    observer.observe(feed);
    return () => observer.disconnect();
  }, []);

  const restoredDraftRef = useRef(false);
  useEffect(() => {
    if (!restoredDraftRef.current && draft) {
      restoredDraftRef.current = true;
      setLocalDraft(draft);
    }
  }, [draft]);

  const [isWideDesktop, setIsWideDesktop] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(min-width: 1200px) and (min-height: 460px)").matches,
  );
  const typingTimer = useRef<number | undefined>(undefined);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const nearBottom = useRef(true);
  const previousIds = useRef<string[]>([]);
  const previousFirstOffset = useRef(0);
  const searchScroll = useRef(0);
  const searchOpenRef = useRef(false);
  const readFrame = useRef<number | undefined>(undefined);
  const lastScrollTopRef = useRef(0);
  const waterAccumRef = useRef(0);
  const waterPhaseRef = useRef(0);
  searchOpenRef.current = searchOpen;

  const draftValue = localDraft;
  const draftRef = useRef(draftValue);
  draftRef.current = draftValue;
  const partnerStatus = partnerTyping
    ? "Typing…"
    : formatPartnerStatus(Boolean(partnerFocused), partnerLastSeenAt);

  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const searchQuery = query.trim();
  const matches = useMemo(() => {
    if (!searchQuery) return [];
    const needle = searchQuery.toLocaleLowerCase();
    return messages.filter(
      (message) =>
        message.kind === "text" &&
        message.text?.toLocaleLowerCase().includes(needle),
    );
  }, [messages, searchQuery]);
  const activeMatch = matches.length
    ? matches[Math.min(matchIndex, matches.length - 1)]?.id
    : undefined;

  function updateDraft(text: string) {
    setLocalDraft(text);
    onDraftChange?.(text);
  }

  function stopTyping() {
    window.clearTimeout(typingTimer.current);
    typingTimer.current = undefined;
    setTyping(false);
    onTypingChange?.(false);
  }

  function editDraft(text: string) {
    updateDraft(text);
    window.clearTimeout(typingTimer.current);
    const active = Boolean(text.trim()) && !voiceActive;
    setTyping(active);
    onTypingChange?.(active);
    if (active) typingTimer.current = window.setTimeout(stopTyping, 3000);
  }

  useEffect(() => () => window.clearTimeout(typingTimer.current), []);

  function readVisible() {
    const feed = feedRef.current;
    if (!feed || document.visibilityState !== "visible" || !document.hasFocus())
      return;
    const elements = feed.querySelectorAll<HTMLElement>("[data-message-id]");
    if (!elements.length) return;
    const bounds = feed.getBoundingClientRect();
    // Binary-search the first visible message so long histories stay O(log N).
    let low = 0;
    let high = elements.length - 1;
    let start = elements.length;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (elements[mid].getBoundingClientRect().bottom > bounds.top) {
        start = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    for (let i = start; i < elements.length; i++) {
      const element = elements[i];
      if (element.getBoundingClientRect().top >= bounds.bottom) break;
      const seq = messageById.get(element.dataset.messageId!)?.seq;
      if (seq !== undefined) onVisibleMessage?.(seq);
    }
  }

  function scrollToBottom() {
    const feed = feedRef.current;
    if (!feed) return;
    feed.scrollTop = feed.scrollHeight;
    nearBottom.current = true;
    setNewCount(0);
    readVisible();
  }

  function scrollToMessage(id: string) {
    const target = feedRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(id)}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    target.classList.remove("reply-jump-flash");
    void target.offsetWidth;
    target.classList.add("reply-jump-flash");
    window.setTimeout(() => target.classList.remove("reply-jump-flash"), 1200);
  }

  function updateScroll() {
    const feed = feedRef.current;
    if (!feed) return;
    const prevTop = lastScrollTopRef.current;
    const nextTop = feed.scrollTop;
    lastScrollTopRef.current = nextTop;
    // Step Minecraft water scrollbar palette strictly on upward scroll (0 fps at rest).
    if (nextTop < prevTop) {
      waterAccumRef.current += prevTop - nextTop;
      if (waterAccumRef.current >= 24) {
        const steps = Math.floor(waterAccumRef.current / 24);
        waterAccumRef.current %= 24;
        const nextPhase = (waterPhaseRef.current + steps) & 3;
        if (nextPhase !== waterPhaseRef.current) {
          waterPhaseRef.current = nextPhase;
          feed.dataset.waterPhase = String(nextPhase);
        }
      }
    }
    nearBottom.current =
      feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 80;
    if (nearBottom.current) {
      setNewCount(0);
    }
    if (readFrame.current === undefined) {
      readFrame.current = window.requestAnimationFrame(() => {
        readFrame.current = undefined;
        readVisible();
      });
    }
  }

  useEffect(
    () => () => {
      if (readFrame.current !== undefined) {
        window.cancelAnimationFrame(readFrame.current);
      }
    },
    [],
  );

  // Fallback textarea auto-grow only for browsers lacking CSS field-sizing.
  useLayoutEffect(() => {
    const textarea = composerRef.current;
    if (
      !textarea ||
      (typeof CSS !== "undefined" &&
        typeof CSS.supports === "function" &&
        CSS.supports("field-sizing", "content"))
    )
      return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(144, Math.max(48, textarea.scrollHeight))}px`;
  }, [draftValue]);

  const scrollAfterLayout = useEffectEvent(scrollToBottom);
  const readOnFocus = useEffectEvent(readVisible);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const previous = previousIds.current;
    const ids = messages.map((message) => message.id);
    const previousFirst = previous[0];
    const previousLast = previous.at(-1);
    const firstIndex = previousFirst ? ids.indexOf(previousFirst) : -1;
    const lastIndex = previousLast ? ids.indexOf(previousLast) : -1;
    if (!previous.length || (nearBottom.current && !searchOpenRef.current)) {
      scrollAfterLayout();
    } else {
      if (firstIndex > 0) {
        const anchor = feed.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(previousFirst)}"]`,
        );
        if (anchor) {
          const offset =
            anchor.getBoundingClientRect().top -
            feed.getBoundingClientRect().top +
            feed.scrollTop;
          feed.scrollTop += offset - previousFirstOffset.current;
        }
      }
      if (lastIndex >= 0 && lastIndex < ids.length - 1)
        setNewCount((count) => count + ids.length - lastIndex - 1);
      readOnFocus();
    }
    previousIds.current = ids;
    const first = feed.querySelector<HTMLElement>("[data-message-id]");
    previousFirstOffset.current = first
      ? first.getBoundingClientRect().top -
        feed.getBoundingClientRect().top +
        feed.scrollTop
      : 0;
  }, [messages]);

  useEffect(() => {
    const onFocus = () => readOnFocus();
    const media = window.matchMedia(
      "(min-width: 1200px) and (min-height: 460px)",
    );
    const onMedia = () => setIsWideDesktop(media.matches);
    const onPointerDown = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (menu?.open && !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && menuRef.current?.open) {
        menuRef.current.open = false;
        menuRef.current.querySelector("summary")?.focus();
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    media.addEventListener("change", onMedia);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      media.removeEventListener("change", onMedia);
    };
  }, []);

  function toggleSearch() {
    if (searchOpen) {
      setSearchOpen(false);
      setQuery("");
      setMatchIndex(0);
      requestAnimationFrame(() => {
        if (feedRef.current) feedRef.current.scrollTop = searchScroll.current;
        searchButtonRef.current?.focus();
      });
    } else {
      searchScroll.current = feedRef.current?.scrollTop || 0;
      setSearchOpen(true);
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  useEffect(() => {
    if (activeMatch) scrollToMessage(activeMatch);
  }, [activeMatch]);

  function moveMatch(direction: number) {
    if (!matches.length) return;
    setMatchIndex(
      (index) => (index + direction + matches.length) % matches.length,
    );
  }

  const selectReply = useCallback((message: ChatMessage) => {
    setReplyTo(message);
    setActiveMessageId(null);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);
  const toggleActiveMessage = useCallback((id: string) => {
    setActiveMessageId((current) => (current === id ? null : id));
  }, []);
  const handlePlayMessage = useCallback((id: string) => {
    setPlayingId(id);
  }, []);
  const handleReplyMessage = useCallback(
    (message: ChatMessage) => selectReply(message),
    [selectReply],
  );
  const handleJumpToReply = useCallback((replyId: string) => {
    scrollToMessage(replyId);
  }, []);
  const handleCopyFailed = useCallback(
    (message: ChatMessage) => {
      void (async () => {
        try {
          if (onCopyFailed) await onCopyFailed(message.id);
          else if (message.text)
            await navigator.clipboard.writeText(message.text);
        } catch {
          setComposerError(
            "Could not copy message. You can select and copy its text.",
          );
        }
      })();
    },
    [onCopyFailed],
  );

  async function sendText(event?: FormEvent) {
    event?.preventDefault();
    if (!draftValue.trim() || sending || voiceActive) return;
    const text = draftValue;
    stopTyping();
    setSending(true);
    setComposerError("");
    try {
      nearBottom.current = true;
      if (await onSendText(text, replyTo?.id)) {
        if (draftRef.current === text) updateDraft("");
        setReplyTo(null);
      } else {
        setComposerError(
          "Could not queue the message. Your draft is still here.",
        );
      }
    } catch {
      setComposerError(
        "Could not queue the message. Your draft is still here.",
      );
    } finally {
      setSending(false);
      // Avoid async focus() on touch devices, which nudges mobile soft keyboards.
      if (window.matchMedia("(pointer: fine)").matches) {
        requestAnimationFrame(() => composerRef.current?.focus());
      }
    }
  }

  async function sendVoice(recording: VoiceRecording) {
    if (!onSendVoice) return false;
    setComposerError("");
    nearBottom.current = true;
    const accepted = await onSendVoice(recording, replyTo?.id);
    if (accepted) setReplyTo(null);
    return accepted;
  }

  function composerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      window.matchMedia("(pointer: fine) and (min-width: 600px)").matches
    ) {
      event.preventDefault();
      void sendText();
    }
  }

  const rendered = useMemo(
    () =>
      messages.map((message, index) => {
        const previous = messages[index - 1];
        const date = new Date(message.createdAt);
        const validDate = !Number.isNaN(date.getTime());
        const newDay =
          validDate &&
          (!previous ||
            dateKey(new Date(previous.createdAt)) !== dateKey(date));
        const unread = message.id === firstUnreadId;
        return (
          <div key={message.id}>
            {newDay && (
              <div className="day-divider">
                <span>{dayLabel(date)}</span>
              </div>
            )}
            {unread && (
              <div className="unread-divider" role="status">
                Unread messages
              </div>
            )}
            <MessageRow
              message={message}
              original={
                message.replyTo ? messageById.get(message.replyTo) : undefined
              }
              grouped={Boolean(
                previous &&
                previous.mine === message.mine &&
                !newDay &&
                !unread,
              )}
              focused={message.id === activeMatch}
              selected={activeMessageId === message.id}
              query={searchQuery}
              audioActive={playingId === message.id}
              layoutWidth={layoutWidth}
              onSelect={toggleActiveMessage}
              onPlay={handlePlayMessage}
              onReply={handleReplyMessage}
              onRetry={onRetry}
              onDiscard={onDiscardFailed}
              onCopy={handleCopyFailed}
              onLoadAudio={onLoadAudio}
              onJumpToReply={message.replyTo ? handleJumpToReply : undefined}
            />
          </div>
        );
      }),
    [
      messages,
      firstUnreadId,
      messageById,
      activeMatch,
      activeMessageId,
      searchQuery,
      playingId,
      layoutWidth,
      toggleActiveMessage,
      handlePlayMessage,
      handleReplyMessage,
      onRetry,
      onDiscardFailed,
      handleCopyFailed,
      onLoadAudio,
      handleJumpToReply,
    ],
  );

  return (
    <main className="chat-shell">
      {isWideDesktop && ownSlot && ownName && (
        <Suspense fallback={null}>
          <PersonaDesktop
            ownSlot={ownSlot}
            ownName={ownName}
            partnerName={partnerName}
            messages={messages}
            typing={typing && !voiceActive}
            partnerTyping={partnerTyping}
            presence={presence}
          />
        </Suspense>
      )}
      <ChatHeader
        partnerName={partnerName}
        connection={connection}
        partnerStatus={partnerStatus}
        partnerFocused={partnerFocused}
        presence={presence}
        isWideDesktop={isWideDesktop}
        searchOpen={searchOpen}
        searchButtonRef={searchButtonRef}
        menuRef={menuRef}
        onToggleSearch={toggleSearch}
        onSettings={onSettings}
        onLock={onLock}
      />
      {searchOpen && (
        <ChatSearchBar
          searchRef={searchRef}
          query={query}
          searchQuery={searchQuery}
          matchCount={matches.length}
          matchIndex={matchIndex}
          hasOlder={hasOlder}
          loadingOlder={loadingOlder}
          onQueryChange={(value) => {
            setQuery(value);
            setMatchIndex(0);
          }}
          onMoveMatch={moveMatch}
          onClose={toggleSearch}
          onLoadOlder={onLoadOlder}
        />
      )}
      {(connection !== "online" || error) && (
        <div className="conversation-notice" role="status">
          <span>
            {connection === "offline" && !navigator.onLine
              ? "Offline. New messages can be queued until connection returns."
              : error || "Reconnecting…"}
          </span>
          {onRefresh && (
            <button type="button" className="text-button" onClick={onRefresh}>
              <RefreshCw size={16} /> Retry
            </button>
          )}
        </div>
      )}
      <section className="chat-feed-wrap" aria-label="Conversation">
        <div className="desktop-partner-pill" aria-live="polite">
          <span
            className={`connection-dot ${partnerFocused ? "pill-dot-online" : partnerStatus ? "pill-dot-away" : `pill-dot-${connection}`}`}
          />
          <span className="pill-name">{partnerName}</span>
          {partnerStatus && (
            <span
              className={`pill-status${partnerFocused ? " pill-status-online" : ""}`}
            >
              {partnerStatus}
            </span>
          )}
        </div>
        <div
          className="chat-feed"
          ref={feedRef}
          onScroll={updateScroll}
          data-water-phase="0"
          tabIndex={0}
          aria-label="Message history"
        >
          {hasOlder && onLoadOlder && (
            <div className="older-history">
              <button
                className="secondary-button compact-button"
                type="button"
                disabled={loadingOlder}
                onClick={() => void onLoadOlder()}
              >
                <ArrowUp size={16} />{" "}
                {loadingOlder ? "Loading…" : "Load older messages"}
              </button>
            </div>
          )}
          {loading && messages.length === 0 ? (
            <div className="loading-history" role="status">
              <span className="sr-only">Loading conversation</span>
              <div className="skeleton-bubble" />
              <div className="skeleton-bubble right" />
              <div className="skeleton-bubble short" />
            </div>
          ) : !messages.length ? (
            <div className="empty-conversation">
              <div className="empty-icon">
                <MessageCircle size={29} strokeWidth={1.55} />
              </div>
              <h2>
                {error ? "Unable to load messages" : "Start the conversation"}
              </h2>
              <p>
                {error
                  ? "Try reconnecting to see your conversation."
                  : "Send a message whenever you’re ready."}
              </p>
            </div>
          ) : (
            rendered
          )}
        </div>
        {newCount > 0 && (
          <button
            className="jump-button"
            type="button"
            onClick={scrollToBottom}
          >
            <ArrowDown size={17} /> {newCount} new{" "}
            {newCount === 1 ? "message" : "messages"}
          </button>
        )}
      </section>
      <div className="sr-only" aria-live="polite">
        {newCount > 0 ? `${newCount} new messages` : ""}
      </div>
      <MessageComposer
        composerRef={composerRef}
        draftValue={draftValue}
        sending={sending}
        voiceActive={voiceActive}
        playbackActive={playingId === "preview"}
        replyTo={replyTo}
        composerError={composerError}
        hasVoice={Boolean(onSendVoice)}
        onDraftChange={editDraft}
        onBlur={stopTyping}
        onKeyDown={composerKey}
        onSubmit={(event) => void sendText(event)}
        onCancelReply={() => setReplyTo(null)}
        onDismissError={() => setComposerError("")}
        onSendVoice={sendVoice}
        onVoiceModeChange={(active) => {
          if (active) stopTyping();
          setVoiceActive(active);
        }}
        onVoiceError={setComposerError}
        onVoicePlaybackStart={() => setPlayingId("preview")}
      />
    </main>
  );
}
