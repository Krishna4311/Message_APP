import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock3,
} from "lucide-react";
import type { ChatMessage, MessageStatus } from "../../types/chat";

export const MESSAGE_STATUSES: Record<MessageStatus, string> = {
  queued: "Queued offline",
  sending: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Couldn’t send",
};

export function shortMessage(message?: ChatMessage) {
  if (!message) return "Original message unavailable";
  if (message.kind === "audio") return "Voice message";
  if (message.kind === "unreadable") return "Message could not be decrypted";
  return message.text || "";
}

export function StatusIcon({ status }: { status: MessageStatus }) {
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
