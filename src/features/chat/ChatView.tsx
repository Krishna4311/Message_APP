import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCheck,
  ChevronDown,
  Clock3,
  Copy,
  Ellipsis,
  LockKeyhole,
  MessageCircle,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings,
  X,
} from "lucide-react";
import { AppMark } from "../../components/AppMark";
import { IconButton } from "../../components/IconButton";
import { splitMessageLinks } from "../../lib/textLinks";
import type {
  ChatMessage,
  Connection,
  MessageStatus,
  VoiceRecording,
} from "../../components/uiTypes";
import { VoiceControls, VoicePlayer } from "../voice/VoiceControls";
import type { MemberSlot } from "./characters/CharacterCompanions";

const CharacterCompanions = lazy(() =>
  import("./characters/CharacterCompanions").then((mod) => ({
    default: mod.CharacterCompanions,
  })),
);
const PersonaMobile = lazy(() =>
  import("./characters/PersonaMobile").then((mod) => ({
    default: mod.PersonaMobile,
  })),
);

export interface ChatViewProps {
  partnerName: string;
  ownName?: string;
  ownSlot?: MemberSlot;
  presence?: { A: boolean; B: boolean };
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

const statuses: Record<MessageStatus, string> = {
  queued: "Queued offline",
  sending: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Couldn’t send",
};
const connections: Record<Connection, string> = {
  online: "Connected",
  connecting: "Connecting…",
  offline: "Offline",
};
const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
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

function shortMessage(message?: ChatMessage) {
  if (!message) return "Original message unavailable";
  if (message.kind === "audio") return "Voice message";
  if (message.kind === "unreadable") return "Message could not be decrypted";
  return message.text || "";
}

function StatusIcon({ status }: { status: MessageStatus }) {
  switch (status) {
    case "queued":
      return <Clock3 size={13} aria-hidden="true" />;
    case "sending":
      return <span className="status-dot-sending" aria-hidden="true" />;
    case "sent":
      return <Check size={14} strokeWidth={2.2} aria-hidden="true" />;
    case "delivered":
      return <CheckCheck size={14} strokeWidth={2} aria-hidden="true" />;
    case "read":
      return <CheckCheck size={14} strokeWidth={2.6} aria-hidden="true" />;
    case "failed":
      return <AlertCircle size={14} aria-hidden="true" />;
  }
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return text;
  const lower = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  const result: ReactNode[] = [];
  let offset = 0;
  let index = lower.indexOf(needle);
  while (index >= 0) {
    result.push(text.slice(offset, index));
    result.push(
      <mark key={index}>{text.slice(index, index + query.length)}</mark>,
    );
    offset = index + query.length;
    index = lower.indexOf(needle, offset);
  }
  result.push(text.slice(offset));
  return <>{result}</>;
}

function MessageTextContent({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => splitMessageLinks(text), [text]);
  return (
    <>
      {segments.map((segment, idx) =>
        segment.type === "link" ? (
          <a
            key={idx}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
          >
            <Highlight text={segment.value} query={query} />
          </a>
        ) : (
          <Highlight key={idx} text={segment.value} query={query} />
        ),
      )}
    </>
  );
}

interface MessageRowProps {
  message: ChatMessage;
  original?: ChatMessage;
  query: string;
  focused: boolean;
  grouped: boolean;
  audioActive: boolean;
  onReply: () => void;
  onRetry?: () => void;
  onDiscard?: () => void;
  onCopy?: () => void;
  onPlay: () => void;
  onLoadAudio?: () => Promise<Blob>;
  onJumpToReply?: () => void;
}

const MessageRow = memo(function MessageRow({
  message,
  original,
  query,
  focused,
  grouped,
  audioActive,
  onReply,
  onRetry,
  onDiscard,
  onCopy,
  onPlay,
  onLoadAudio,
  onJumpToReply,
}: MessageRowProps) {
  const [copied, setCopied] = useState(false);
  const timestamp = new Date(message.createdAt);
  const validTime = !Number.isNaN(timestamp.getTime());
  const sender = message.mine ? "You" : message.senderName;
  const label = `${sender}${validTime ? `, ${timeFormat.format(timestamp)}` : ""}${message.status ? `, ${statuses[message.status]}` : ""}`;
  async function copyMessageText() {
    if (!message.text) return;
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      onCopy?.();
    }
  }
  return (
    <article
      className={`message-row ${message.mine ? "mine" : "theirs"} ${grouped ? "message-grouped" : ""} ${focused ? "search-match" : ""}`}
      data-message-id={message.id}
      aria-label={label}
    >
      <div className="message-cluster">
        <div
          className={`message-bubble ${message.kind === "audio" ? "audio-bubble" : ""}`}
        >
          {message.replyTo && (
            <button
              type="button"
              className="message-quote"
              onClick={onJumpToReply}
              disabled={!original || !onJumpToReply}
            >
              <span className="quote-name">
                {original?.mine ? "You" : original?.senderName || "Reply"}
              </span>
              <span className="quote-text">{shortMessage(original)}</span>
            </button>
          )}
          {message.kind === "audio" ? (
            onLoadAudio ? (
              <VoicePlayer
                durationMs={message.durationMs}
                active={audioActive}
                loadAudio={onLoadAudio}
                onPlayRequest={onPlay}
              />
            ) : (
              <p className="message-text">Voice message unavailable.</p>
            )
          ) : message.kind === "unreadable" ? (
            <p className="message-text unreadable">
              This message could not be decrypted.
            </p>
          ) : (
            <p className="message-text">
              <MessageTextContent text={message.text || ""} query={query} />
            </p>
          )}
          <div className="message-meta">
            {validTime && (
              <time dateTime={message.createdAt}>
                {timeFormat.format(timestamp)}
              </time>
            )}
            {message.mine && message.status && (
              <span
                className={`message-status status-${message.status}`}
                role="img"
                aria-label={statuses[message.status]}
                title={statuses[message.status]}
              >
                <StatusIcon status={message.status} />
              </span>
            )}
          </div>
        </div>
        <div className="message-actions">
          <IconButton
            label={`Reply to message from ${sender}`}
            onClick={onReply}
          >
            <Reply size={18} />
          </IconButton>
          {message.kind === "text" && message.text && (
            <IconButton
              label={copied ? "Message copied" : `Copy message from ${sender}`}
              onClick={() => void copyMessageText()}
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </IconButton>
          )}
        </div>
      </div>
      {message.status === "failed" && (
        <div className="failed-actions">
          {message.error && <p>{message.error}</p>}
          {onRetry && (
            <button type="button" className="text-button" onClick={onRetry}>
              <RefreshCw size={16} /> Retry
            </button>
          )}
          {onCopy && message.kind === "text" && (
            <button type="button" className="text-button" onClick={onCopy}>
              <Copy size={15} /> Copy
            </button>
          )}
          {onDiscard && (
            <button
              type="button"
              className="text-button danger-text"
              onClick={onDiscard}
            >
              <X size={15} /> Discard
            </button>
          )}
        </div>
      )}
    </article>
  );
});

export function ChatView({
  partnerName,
  ownName,
  ownSlot,
  presence,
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
  const [localDraft, setLocalDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [newCount, setNewCount] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [typing, setTyping] = useState(false);
  const [isWideDesktop, setIsWideDesktop] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(min-width: 1200px) and (min-height: 460px)").matches,
  );
  const typingTimer = useRef<number | undefined>(undefined);
  const feedRef = useRef<HTMLDivElement>(null);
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
  searchOpenRef.current = searchOpen;
  const draftValue = draft ?? localDraft;
  const draftRef = useRef(draftValue);
  draftRef.current = draftValue;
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
    if (onDraftChange) onDraftChange(text);
    if (draft === undefined) setLocalDraft(text);
  }

  function stopTyping() {
    window.clearTimeout(typingTimer.current);
    typingTimer.current = undefined;
    setTyping(false);
  }

  function editDraft(text: string) {
    updateDraft(text);
    window.clearTimeout(typingTimer.current);
    setTyping(Boolean(text.trim()));
    if (text.trim()) typingTimer.current = window.setTimeout(stopTyping, 3000);
  }

  useEffect(() => () => window.clearTimeout(typingTimer.current), []);

  function readVisible() {
    const feed = feedRef.current;
    if (!feed || document.visibilityState !== "visible" || !document.hasFocus())
      return;
    const bounds = feed.getBoundingClientRect();
    for (const element of feed.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    )) {
      const rect = element.getBoundingClientRect();
      if (rect.top >= bounds.bottom) break;
      if (rect.bottom <= bounds.top) continue;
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

  function selectReply(message: ChatMessage) {
    setReplyTo(message);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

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
    if (accepted) {
      setReplyTo(null);
    }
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

  async function copyFailed(message: ChatMessage) {
    try {
      if (onCopyFailed) await onCopyFailed(message.id);
      else if (message.text) await navigator.clipboard.writeText(message.text);
    } catch {
      setComposerError(
        "Could not copy message. You can select and copy its text.",
      );
    }
  }

  const rendered = messages.map((message, index) => {
    const previous = messages[index - 1];
    const date = new Date(message.createdAt);
    const validDate = !Number.isNaN(date.getTime());
    const newDay =
      validDate &&
      (!previous || dateKey(new Date(previous.createdAt)) !== dateKey(date));
    const unread = message.id === firstUnreadId;
    return (
      <div key={message.id} className="message-entry">
        {newDay && (
          <div className="day-divider">
            <span>{dayLabel(date)}</span>
          </div>
        )}
        {unread && (
          <div className="unread-divider">
            <span>Unread messages</span>
          </div>
        )}
        <MessageRow
          message={message}
          original={
            message.replyTo ? messageById.get(message.replyTo) : undefined
          }
          grouped={Boolean(
            previous && previous.mine === message.mine && !newDay && !unread,
          )}
          focused={message.id === activeMatch}
          query={searchQuery}
          audioActive={playingId === message.id}
          onPlay={() => setPlayingId(message.id)}
          onReply={() => selectReply(message)}
          onRetry={onRetry ? () => onRetry(message.id) : undefined}
          onDiscard={
            onDiscardFailed ? () => onDiscardFailed(message.id) : undefined
          }
          onCopy={() => void copyFailed(message)}
          onLoadAudio={onLoadAudio ? () => onLoadAudio(message.id) : undefined}
          onJumpToReply={
            message.replyTo
              ? () => scrollToMessage(message.replyTo!)
              : undefined
          }
        />
      </div>
    );
  });

  return (
    <main className="chat-shell">
      {isWideDesktop && ownSlot && ownName && (
        <Suspense fallback={null}>
          <CharacterCompanions
            ownSlot={ownSlot}
            ownName={ownName}
            partnerName={partnerName}
            messages={messages}
            typing={typing && !voiceActive}
            presence={presence}
          />
        </Suspense>
      )}
      <header
        className="chat-header"
        aria-label={`${partnerName} conversation`}
      >
        <div className="chat-identity">
          <AppMark className="header-mark" />
          <div className="chat-heading">
            <h1>{partnerName}</h1>
            <p
              className={`connection-label connection-${connection}`}
              title={`${partnerName} — ${connections[connection]}`}
            >
              <span className="connection-dot" aria-hidden="true" />
              <span className="connection-text">{connections[connection]}</span>
            </p>
          </div>
        </div>
        {!isWideDesktop && (
          <Suspense fallback={null}>
            <PersonaMobile presence={presence} />
          </Suspense>
        )}
        <nav className="header-actions" aria-label="Conversation controls">
          <button
            type="button"
            className="icon-button"
            aria-label={searchOpen ? "Close search" : "Search messages"}
            aria-expanded={searchOpen}
            ref={searchButtonRef}
            title="Search messages"
            onClick={toggleSearch}
          >
            <Search size={22} />
          </button>
          <IconButton
            className="desktop-header-action"
            label="Settings"
            onClick={onSettings}
          >
            <Settings size={22} />
          </IconButton>
          <IconButton
            className="desktop-header-action"
            label="Lock conversation"
            onClick={onLock}
          >
            <LockKeyhole size={21} />
          </IconButton>
          <details className="header-overflow" ref={menuRef}>
            <summary className="icon-button" aria-label="More options">
              <Ellipsis size={24} />
            </summary>
            <div className="overflow-menu">
              <button
                type="button"
                onClick={() => {
                  if (menuRef.current) {
                    menuRef.current.open = false;
                    menuRef.current.querySelector("summary")?.focus();
                  }
                  onSettings();
                }}
              >
                <Settings size={19} /> Settings
              </button>
              <button
                type="button"
                onClick={() => {
                  if (menuRef.current) menuRef.current.open = false;
                  onLock();
                }}
              >
                <LockKeyhole size={19} /> Lock conversation
              </button>
            </div>
          </details>
        </nav>
      </header>
      {searchOpen && (
        <section className="search-panel" aria-label="Search messages">
          <div className="search-field">
            <Search size={19} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search messages"
              aria-label="Search messages"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setMatchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") toggleSearch();
                else if (event.key === "Enter")
                  moveMatch(event.shiftKey ? -1 : 1);
              }}
            />
            <span className="search-count" role="status">
              {searchQuery
                ? matches.length
                  ? `${Math.min(matchIndex + 1, matches.length)} of ${matches.length}`
                  : "No results"
                : ""}
            </span>
          </div>
          <div className="search-buttons">
            <IconButton
              label="Previous result"
              disabled={matches.length === 0}
              onClick={() => moveMatch(-1)}
            >
              <ArrowUp size={19} />
            </IconButton>
            <IconButton
              label="Next result"
              disabled={matches.length === 0}
              onClick={() => moveMatch(1)}
            >
              <ChevronDown size={20} />
            </IconButton>
            <IconButton label="Close search" onClick={toggleSearch}>
              <X size={20} />
            </IconButton>
          </div>
          {searchQuery && hasOlder && onLoadOlder && (
            <button
              className="text-button search-older"
              type="button"
              disabled={loadingOlder}
              onClick={() => void onLoadOlder()}
            >
              {loadingOlder
                ? "Searching older messages…"
                : "Search older messages"}
            </button>
          )}
        </section>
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
        <div className="desktop-partner-pill" aria-hidden="true">
          <span
            className={`connection-dot pill-dot-${connection}`}
          />
          <span>{partnerName}</span>
        </div>
        <div
          className="chat-feed"
          ref={feedRef}
          onScroll={updateScroll}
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
      <footer className="chat-composer">
        {replyTo && (
          <div className="reply-preview">
            <Reply size={19} aria-hidden="true" />
            <div>
              <strong>
                Replying to {replyTo.mine ? "yourself" : replyTo.senderName}
              </strong>
              <span>{shortMessage(replyTo)}</span>
            </div>
            <IconButton label="Cancel reply" onClick={() => setReplyTo(null)}>
              <X size={19} />
            </IconButton>
          </div>
        )}
        {composerError && (
          <p className="form-error composer-error" role="alert">
            {composerError}
            <IconButton
              label="Dismiss error"
              onClick={() => setComposerError("")}
            >
              <X size={17} />
            </IconButton>
          </p>
        )}
        <form
          className={`composer-row ${voiceActive ? "voice-mode" : ""}`}
          onSubmit={(event) => void sendText(event)}
        >
          {onSendVoice && (
            <VoiceControls
              disabled={sending}
              onSend={sendVoice}
              onModeChange={setVoiceActive}
              onError={setComposerError}
              onPlaybackStart={() => setPlayingId("preview")}
              playbackActive={playingId === "preview"}
            />
          )}
          {!voiceActive && (
            <>
              <textarea
                ref={composerRef}
                id="message-composer"
                aria-label="Message"
                placeholder="Write a message…"
                rows={1}
                value={draftValue}
                onChange={(event) => editDraft(event.target.value)}
                onBlur={stopTyping}
                onKeyDown={composerKey}
              />
              <button
                type="submit"
                className="icon-button send-button"
                aria-label="Send message"
                title="Send message"
                disabled={!draftValue.trim() || sending}
                onPointerDown={(event) => {
                  // Prevent mobile send tap from blurring textarea & bouncing keyboard.
                  if (!event.currentTarget.disabled) event.preventDefault();
                }}
              >
                <Send size={21} />
              </button>
            </>
          )}
        </form>
      </footer>
    </main>
  );
}
