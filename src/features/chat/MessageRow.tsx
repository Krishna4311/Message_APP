import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Copy, RefreshCw, Reply, X } from "lucide-react";
import { IconButton } from "../../components/IconButton";
import type { ChatMessage } from "../../types/chat";
import { VoicePlayer } from "../voice/VoiceControls";
import { MESSAGE_STATUSES, StatusIcon, shortMessage } from "./StatusIcon";
import { fitBubbleWidth } from "./utils/fitBubbleWidth";
import { splitMessageLinks } from "./utils/textLinks";
import { useSwipeToReply } from "./useSwipeToReply";

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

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

export interface MessageRowProps {
  message: ChatMessage;
  original?: ChatMessage;
  query: string;
  focused: boolean;
  grouped: boolean;
  selected: boolean;
  audioActive: boolean;
  layoutWidth: number;
  onSelect: (id: string) => void;
  onReply: (message: ChatMessage) => void;
  onRetry?: (id: string) => void;
  onDiscard?: (id: string) => void;
  onCopy?: (message: ChatMessage) => void;
  onPlay: (id: string) => void;
  onLoadAudio?: (id: string) => Promise<Blob>;
  onJumpToReply?: (replyId: string) => void;
}

export const MessageRow = memo(function MessageRow({
  message,
  original,
  query,
  focused,
  grouped,
  selected,
  audioActive,
  layoutWidth,
  onSelect,
  onReply,
  onRetry,
  onDiscard,
  onCopy,
  onPlay,
  onLoadAudio,
  onJumpToReply,
}: MessageRowProps) {
  const [copied, setCopied] = useState(false);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const hasCopy = message.kind === "text" && Boolean(message.text);
  const swipe = useSwipeToReply({
    mine: message.mine,
    onReply: () => onReply(message),
  });
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!bubble) return;
    if (message.kind !== "text" || message.replyTo) {
      bubble.style.removeProperty("width");
      return;
    }
    fitBubbleWidth(bubble);
  }, [message.text, message.kind, message.replyTo, layoutWidth]);

  const timestamp = new Date(message.createdAt);
  const validTime = !Number.isNaN(timestamp.getTime());
  const sender = message.mine ? "You" : message.senderName;
  const label = `${sender}${validTime ? `, ${timeFormat.format(timestamp)}` : ""}${message.status ? `, ${MESSAGE_STATUSES[message.status]}` : ""}`;
  const loadOwnAudio = useMemo(
    () => (onLoadAudio ? () => onLoadAudio(message.id) : undefined),
    [onLoadAudio, message.id],
  );

  async function copyMessageText() {
    if (!message.text) return;
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      onCopy?.(message);
    }
  }

  return (
    <article
      className={`message-row ${message.mine ? "mine" : "theirs"} ${grouped ? "message-grouped" : ""} ${focused ? "search-match" : ""} ${selected ? "actions-open" : ""} ${hasCopy ? "has-copy" : ""}`}
      data-message-id={message.id}
      aria-label={label}
    >
      <div className="message-swipe-row">
        <div
          ref={swipe.indicatorRef}
          className="swipe-reply-indicator"
          aria-hidden="true"
        >
          <Reply size={16} />
        </div>
        <div
          ref={swipe.clusterRef}
          className="message-cluster"
          {...swipe.handlers}
        >
          <div
            ref={bubbleRef}
            className={`message-bubble ${message.kind === "audio" ? "audio-bubble" : ""}`}
            onClick={() => {
              if (swipe.shouldSuppressClick()) return;
              onSelect(message.id);
            }}
          >
            {message.replyTo && (
              <button
                type="button"
                className="message-quote"
                onClick={(event) => {
                  event.stopPropagation();
                  if (message.replyTo) onJumpToReply?.(message.replyTo);
                }}
                disabled={!original || !onJumpToReply}
              >
                <span className="quote-name">
                  {original?.mine ? "You" : original?.senderName || "Reply"}
                </span>
                <span className="quote-text">{shortMessage(original)}</span>
              </button>
            )}
            {message.kind === "audio" ? (
              loadOwnAudio ? (
                <VoicePlayer
                  durationMs={message.durationMs}
                  active={audioActive}
                  loadAudio={loadOwnAudio}
                  onPlayRequest={() => onPlay(message.id)}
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
                  aria-label={MESSAGE_STATUSES[message.status]}
                  title={MESSAGE_STATUSES[message.status]}
                >
                  <StatusIcon status={message.status} />
                </span>
              )}
            </div>
          </div>
          <div className="message-actions">
            <IconButton
              className="message-reply-action"
              label={`Reply to message from ${sender}`}
              onClick={() => onReply(message)}
            >
              <Reply size={18} />
            </IconButton>
            {hasCopy && (
              <IconButton
                label={
                  copied ? "Message copied" : `Copy message from ${sender}`
                }
                onClick={() => void copyMessageText()}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </IconButton>
            )}
          </div>
        </div>
      </div>
      {message.status === "failed" && (
        <div className="failed-actions">
          {message.error && <p>{message.error}</p>}
          {onRetry && (
            <button
              type="button"
              className="text-button"
              onClick={() => onRetry(message.id)}
            >
              <RefreshCw size={16} /> Retry
            </button>
          )}
          {onCopy && message.kind === "text" && (
            <button
              type="button"
              className="text-button"
              onClick={() => onCopy(message)}
            >
              <Copy size={15} /> Copy
            </button>
          )}
          {onDiscard && (
            <button
              type="button"
              className="text-button danger-text"
              onClick={() => onDiscard(message.id)}
            >
              <X size={15} /> Discard
            </button>
          )}
        </div>
      )}
    </article>
  );
});
