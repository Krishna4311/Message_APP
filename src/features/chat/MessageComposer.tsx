import type { FormEvent, KeyboardEvent, RefObject } from "react";
import { Reply, Send, X } from "lucide-react";
import { IconButton } from "../../components/IconButton";
import type { ChatMessage, VoiceRecording } from "../../types/chat";
import { VoiceControls } from "../voice/VoiceControls";
import { shortMessage } from "./StatusIcon";

export interface MessageComposerProps {
  composerRef: RefObject<HTMLTextAreaElement | null>;
  draftValue: string;
  sending: boolean;
  voiceActive: boolean;
  playbackActive: boolean;
  replyTo: ChatMessage | null;
  composerError: string;
  hasVoice: boolean;
  onDraftChange: (value: string) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSubmit: (event: FormEvent) => void;
  onCancelReply: () => void;
  onDismissError: () => void;
  onSendVoice: (recording: VoiceRecording) => Promise<boolean>;
  onVoiceModeChange: (active: boolean) => void;
  onVoiceError: (message: string) => void;
  onVoicePlaybackStart: () => void;
}

export function MessageComposer({
  composerRef,
  draftValue,
  sending,
  voiceActive,
  playbackActive,
  replyTo,
  composerError,
  hasVoice,
  onDraftChange,
  onBlur,
  onKeyDown,
  onSubmit,
  onCancelReply,
  onDismissError,
  onSendVoice,
  onVoiceModeChange,
  onVoiceError,
  onVoicePlaybackStart,
}: MessageComposerProps) {
  return (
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
          <IconButton label="Cancel reply" onClick={onCancelReply}>
            <X size={19} />
          </IconButton>
        </div>
      )}
      {composerError && (
        <p className="form-error composer-error" role="alert">
          {composerError}
          <IconButton label="Dismiss error" onClick={onDismissError}>
            <X size={17} />
          </IconButton>
        </p>
      )}
      <form
        className={`composer-row ${voiceActive ? "voice-mode" : ""}`}
        onSubmit={onSubmit}
      >
        {hasVoice && (
          <VoiceControls
            disabled={sending}
            onSend={onSendVoice}
            onModeChange={onVoiceModeChange}
            onError={onVoiceError}
            onPlaybackStart={onVoicePlaybackStart}
            playbackActive={playbackActive}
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
              onChange={(event) => onDraftChange(event.target.value)}
              onBlur={onBlur}
              onKeyDown={onKeyDown}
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
  );
}
