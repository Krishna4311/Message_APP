import { useEffect, useRef, useState, useId } from "react";
import { Mic, Pause, Play, Send, Square, X } from "lucide-react";
import { IconButton } from "../../components/IconButton";
import type { VoiceRecording } from "../../components/uiTypes";

const MAX_DURATION_MS = 120_000;
const MAX_BYTES = 2 * 1024 * 1024 - 1024;
const AUDIO_TYPES = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];
const ALLOWED_AUDIO = /^audio\/(webm|mp4|ogg)(?:;|$)/i;

function formatTime(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export interface VoicePlayerProps {
  durationMs?: number;
  loadAudio: () => Promise<Blob>;
  active: boolean;
  onPlayRequest: () => void;
}

export function VoicePlayer({
  durationMs = 0,
  loadAudio,
  active,
  onPlayRequest,
}: VoicePlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const urlRef = useRef<string | null>(null);
  const mounted = useRef(true);
  const activeRef = useRef(active);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(durationMs);
  const [elapsed, setElapsed] = useState(0);
  const [audioReady, setAudioReady] = useState(false);
  const [speed, setSpeed] = useState<1 | 1.5 | 2>(1);
  const [error, setError] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);

  useEffect(() => {
    activeRef.current = active;
    if (!active) audioRef.current?.pause();
  }, [active]);

  async function toggle() {
    const audio = audioRef.current;
    if (!audio || loading) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    setError("");
    activeRef.current = true;
    onPlayRequest();
    try {
      if (!urlRef.current) {
        setLoading(true);
        const blob = await loadAudio();
        if (!mounted.current) return;
        if (
          !ALLOWED_AUDIO.test(blob.type) ||
          blob.size > MAX_BYTES ||
          blob.size === 0
        ) {
          throw new Error("Unsupported audio");
        }
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        audio.src = url;
        audio.playbackRate = speed;
        setAudioReady(true);
      }
      if (activeRef.current && mounted.current) await audio.play();
    } catch {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
      audio.removeAttribute("src");
      if (mounted.current) {
        setAudioReady(false);
        setError("Could not play voice message. Try again.");
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  function mediaError() {
    setPlaying(false);
    setAudioReady(false);
    setError("Could not play voice message. Try again.");
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    audioRef.current?.removeAttribute("src");
  }

  function cycleSpeed() {
    const next: 1 | 1.5 | 2 = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  }

  return (
    <div className="voice-playback">
      <audio
        ref={audioRef}
        preload="none"
        onTimeUpdate={(e) => setElapsed(e.currentTarget.currentTime * 1000)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration))
            setDuration(e.currentTarget.duration * 1000);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={mediaError}
      />
      <div className="voice-player-row">
        <IconButton
          className="voice-play-button"
          label={playing ? "Pause voice message" : "Play voice message"}
          disabled={loading}
          onClick={() => void toggle()}
        >
          {playing ? (
            <Pause size={21} fill="currentColor" />
          ) : (
            <Play size={21} fill="currentColor" />
          )}
        </IconButton>
        <div className="voice-progress">
          <input
            type="range"
            min={0}
            max={Math.max(duration, 1)}
            step={100}
            value={Math.min(elapsed, duration)}
            aria-label="Voice message playback position"
            aria-valuetext={`${formatTime(elapsed)} of ${formatTime(duration)}`}
            disabled={!audioReady || duration === 0}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (audioRef.current) audioRef.current.currentTime = value / 1000;
              setElapsed(value);
            }}
          />
          <div className="voice-meta">
            <span>{loading ? "Loading…" : formatTime(elapsed)}</span>
            <button
              type="button"
              className="voice-speed-button"
              aria-label={`Playback speed ${speed}x. Click to change.`}
              onClick={cycleSpeed}
            >
              {speed}×
            </button>
            <span>{formatTime(duration)}</span>
          </div>
        </div>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type RecorderState =
  "idle" | "requesting" | "recording" | "stopping" | "preview";
export interface VoiceControlsProps {
  disabled?: boolean;
  onSend: (recording: VoiceRecording) => Promise<boolean> | boolean;
  onModeChange: (active: boolean) => void;
  onError?: (message: string) => void;
  onPlaybackStart?: () => void;
  playbackActive?: boolean;
}

export function VoiceControls({
  disabled,
  onSend,
  onModeChange,
  onError,
  onPlaybackStart,
  playbackActive = true,
}: VoiceControlsProps) {
  const [state, setState] = useState<RecorderState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  const [sending, setSending] = useState(false);
  const [previewActive, setPreviewActive] = useState(false);
  const session = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const startedAt = useRef(0);
  const stoppedAt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);
  const statusId = useId();

  function releaseTracks() {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  function stopTimer() {
    if (timer.current !== undefined) window.clearInterval(timer.current);
    timer.current = undefined;
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      session.current += 1;
      stopTimer();
      if (recorder.current?.state === "recording") recorder.current.stop();
      releaseTracks();
    };
  }, []);

  function reset() {
    session.current += 1;
    stopTimer();
    if (recorder.current?.state === "recording") recorder.current.stop();
    recorder.current = null;
    releaseTracks();
    setRecording(null);
    setElapsed(0);
    setState("idle");
    setPreviewActive(false);
    onModeChange(false);
  }

  function fail(message: string) {
    reset();
    onError?.(message);
  }

  function stop() {
    const current = recorder.current;
    if (!current || current.state !== "recording") return;
    stopTimer();
    stoppedAt.current = performance.now();
    setState("stopping");
    // Wait for onstop before stopping MediaStreamTracks so Safari/Firefox do
    // not truncate the trailing audio buffer before final dataavailable fires.
    current.stop();
  }

  async function begin() {
    if (disabled || state !== "idle") return;
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      onError?.(
        "Voice recording is unavailable in this browser. You can still send text.",
      );
      return;
    }
    onPlaybackStart?.();
    const currentSession = ++session.current;
    setState("requesting");
    onModeChange(true);
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
      });
      if (!alive.current || currentSession !== session.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      const mimeType = AUDIO_TYPES.find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const current = new MediaRecorder(media, {
        ...(mimeType && { mimeType }),
        audioBitsPerSecond: 32_000,
      });
      recorder.current = current;
      const chunks: Blob[] = [];
      let size = 0;
      current.ondataavailable = (event) => {
        if (currentSession !== session.current) return;
        if (event.data.size > 0) {
          size += event.data.size;
          chunks.push(event.data);
          if (size > MAX_BYTES)
            fail("This recording is too large. Try a shorter recording.");
        }
      };
      current.onerror = () => {
        if (currentSession === session.current)
          fail("Could not record audio. Please try again.");
      };
      current.onstop = () => {
        if (!alive.current || currentSession !== session.current) return;
        releaseTracks();
        stopTimer();
        const durationMs = Math.min(
          MAX_DURATION_MS,
          Math.round(
            (stoppedAt.current || performance.now()) - startedAt.current,
          ),
        );
        const blob = new Blob(chunks, {
          type: current.mimeType || chunks[0]?.type,
        });
        if (
          !ALLOWED_AUDIO.test(blob.type) ||
          blob.size === 0 ||
          blob.size > MAX_BYTES ||
          durationMs <= 0
        ) {
          fail("Could not prepare this recording. Try recording again.");
          return;
        }
        setRecording({ blob, mimeType: blob.type, durationMs });
        setState("preview");
      };
      stoppedAt.current = 0;
      startedAt.current = performance.now();
      current.start(250);
      setState("recording");
      timer.current = window.setInterval(() => {
        const duration = performance.now() - startedAt.current;
        setElapsed(Math.min(duration, MAX_DURATION_MS));
        if (duration >= MAX_DURATION_MS) stop();
      }, 200);
    } catch {
      if (alive.current && currentSession === session.current) {
        fail(
          "Microphone access is unavailable. Check browser permissions or send text.",
        );
      }
    }
  }

  async function send() {
    if (!recording || sending) return;
    setSending(true);
    try {
      if (await onSend(recording)) reset();
      else onError?.("Could not queue the voice message. Try again.");
    } catch {
      onError?.("Could not queue the voice message. Try again.");
    } finally {
      if (alive.current) setSending(false);
    }
  }

  if (state === "idle") {
    return (
      <IconButton
        className="mic-button"
        label="Record voice message"
        disabled={disabled}
        onClick={() => void begin()}
      >
        <Mic size={22} />
      </IconButton>
    );
  }

  return (
    <div className="voice-composer" aria-labelledby={statusId}>
      <IconButton label="Cancel recording" disabled={sending} onClick={reset}>
        <X size={22} />
      </IconButton>
      {state === "preview" && recording ? (
        <>
          <div className="voice-preview">
            <span id={statusId} className="voice-preview-label">
              Review recording
            </span>
            <VoicePlayer
              durationMs={recording.durationMs}
              loadAudio={() => Promise.resolve(recording.blob)}
              active={previewActive && playbackActive}
              onPlayRequest={() => {
                setPreviewActive(true);
                onPlaybackStart?.();
              }}
            />
          </div>
          <IconButton
            className="send-button"
            label="Send voice message"
            disabled={sending}
            onClick={() => void send()}
          >
            <Send size={20} />
          </IconButton>
        </>
      ) : (
        <>
          <div className="recording-status" role="status">
            <span className="recording-indicator" aria-hidden="true" />
            <span id={statusId}>
              {state === "requesting"
                ? "Waiting for microphone…"
                : state === "stopping"
                  ? "Preparing…"
                  : "Recording"}
            </span>
            <span className="recording-timer" aria-hidden="true">
              {formatTime(elapsed)}
            </span>
          </div>
          <IconButton
            label="Stop recording"
            disabled={state !== "recording"}
            onClick={stop}
          >
            <Square size={21} fill="currentColor" />
          </IconButton>
        </>
      )}
    </div>
  );
}
