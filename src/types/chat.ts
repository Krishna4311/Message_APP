export type AuthStage = "sign-in" | "unlock" | "create-pin" | "recover-key";
export type AuthInput =
  | { stage: "sign-in"; email: string; password: string }
  | { stage: "unlock"; pin: string }
  | { stage: "create-pin"; pin: string; password: string }
  | { stage: "recover-key"; code: string };

export type Theme = "light" | "dark" | "system" | "asura" | "azure";
export type Connection = "online" | "connecting" | "offline";
export type MessageStatus =
  "queued" | "sending" | "sent" | "delivered" | "read" | "failed";

export interface ChatMessage {
  id: string;
  seq?: number;
  senderName: string;
  mine: boolean;
  createdAt: string;
  kind: "text" | "audio" | "unreadable";
  text?: string;
  durationMs?: number;
  replyTo?: string;
  status?: MessageStatus;
  error?: string;
}

export interface VoiceRecording {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export interface DeviceItem {
  id: string;
  label: string;
  current?: boolean;
  lastActiveAt?: string;
  revoked?: boolean;
}

export type NotificationState =
  "enabled" | "disabled" | "denied" | "unsupported";
