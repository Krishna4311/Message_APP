import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { ChatMessage } from "../../types/chat";
import { usePersonaMotion } from "./usePersonaMotion";
import "./persona-desktop.css";

export type MemberSlot = "A" | "B";

const parts = [
  "head",
  "torso",
  "arm-left",
  "arm-right",
  "leg-left",
  "leg-right",
] as const;
const faces = ["front", "back", "left", "right", "top", "bottom"] as const;
const layers = ["base", "outer"] as const;
const recentWindowMs = 120_000;
const desktopQuery = "(min-width: 1200px) and (min-height: 460px)";

function subscribeDesktop(onChange: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function isDesktop() {
  return window.matchMedia(desktopQuery).matches;
}

function SkinModel({
  slot,
  typing,
  online,
  sceneRef,
}: {
  slot: MemberSlot;
  typing: boolean;
  online: boolean;
  sceneRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={sceneRef}
      className={`skin-scene skin-${slot.toLowerCase()}${typing ? " skin-typing" : ""}${online ? " skin-online" : ""}`}
      aria-hidden="true"
    >
      <div className="skin-ground" />
      <div className="skin-model">
        {parts.map((part) => (
          <div key={part} className={`skin-part skin-${part}`}>
            {layers.map((layer) => (
              <div key={layer} className={`skin-layer skin-${layer}`}>
                {faces.map((face) => (
                  <div key={face} className={`skin-face skin-face-${face}`} />
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function latestFor(messages: ChatMessage[], mine: boolean) {
  // A committed message is the only reliable remote activity signal. Older
  // pagination and pending local outbox entries must not imply new activity.
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (
      message.mine === mine &&
      message.seq !== undefined &&
      message.kind !== "unreadable"
    )
      return message;
  }
  return undefined;
}

function speechText(message: ChatMessage | undefined, now: number) {
  if (!message) return undefined;
  const age = now - Date.parse(message.createdAt);
  if (!Number.isFinite(age) || age >= recentWindowMs) return undefined;
  return message.kind === "audio" ? "Voice message" : message.text;
}

interface CompanionProps {
  slot: MemberSlot;
  name: string;
  message?: ChatMessage;
  typing: boolean;
  online: boolean;
  now: number;
  sceneRef: RefObject<HTMLDivElement | null>;
}

function Companion({
  slot,
  name,
  message,
  typing,
  online,
  now,
  sceneRef,
}: CompanionProps) {
  const text = typing ? "Typing…" : speechText(message, now);
  return (
    <aside
      className={`chat-companion chat-companion-${slot.toLowerCase()}${online ? " companion-online" : ""}`}
      data-online={online ? "true" : "false"}
      aria-hidden="true"
    >
      <div className="companion-speech-space">
        {text && (
          <div
            className={`companion-bubble${typing ? " companion-bubble-typing" : ""}`}
          >
            <p>{text}</p>
          </div>
        )}
      </div>
      <SkinModel
        slot={slot}
        typing={typing}
        online={online}
        sceneRef={sceneRef}
      />
      <span className="companion-name">{name}</span>
    </aside>
  );
}

interface CompanionPairProps {
  ownSlot: MemberSlot;
  ownName: string;
  partnerName: string;
  messages: ChatMessage[];
  typing: boolean;
  partnerTyping: boolean;
  presence?: { A: boolean; B: boolean };
}

export function PersonaDesktop(props: CompanionPairProps) {
  const visible = useSyncExternalStore(
    subscribeDesktop,
    isDesktop,
    () => false,
  );
  return visible ? <DesktopPersonaPair {...props} /> : null;
}

function DesktopPersonaPair({
  ownSlot,
  ownName,
  partnerName,
  messages,
  typing,
  partnerTyping,
  presence,
}: CompanionPairProps) {
  const leftScene = useRef<HTMLDivElement>(null);
  const rightScene = useRef<HTMLDivElement>(null);
  const typingBySlot = useMemo(
    () => ({
      A: ownSlot === "A" ? typing : partnerTyping,
      B: ownSlot === "B" ? typing : partnerTyping,
    }),
    [ownSlot, typing, partnerTyping],
  );
  usePersonaMotion(leftScene, rightScene, typingBySlot);
  const ownLatest = latestFor(messages, true);
  const partnerLatest = latestFor(messages, false);
  const latestOwnAt = ownLatest?.createdAt;
  const latestPartnerAt = partnerLatest?.createdAt;
  const [now, setNow] = useState(Date.now);

  // Wake once at the next bubble's expiry. No animation loop or polling.
  useEffect(() => {
    const current = Date.now();
    const expirations = [latestOwnAt, latestPartnerAt]
      .map((value) => (value ? Date.parse(value) + recentWindowMs : 0))
      .filter((value) => value > current);
    if (expirations.length === 0) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(...expirations) - current + 20,
    );
    return () => window.clearTimeout(timer);
  }, [latestOwnAt, latestPartnerAt, now]);

  // Use current time when the conversation changes to avoid displaying an old
  // bubble when the user returns to a tab after a long inactive period.
  const visibleNow = Math.max(now, Date.now());
  return (
    <>
      <Companion
        slot="A"
        sceneRef={leftScene}
        name={ownSlot === "A" ? ownName : partnerName}
        message={ownSlot === "A" ? ownLatest : partnerLatest}
        typing={typingBySlot.A}
        online={Boolean(presence?.A)}
        now={visibleNow}
      />
      <Companion
        slot="B"
        sceneRef={rightScene}
        name={ownSlot === "B" ? ownName : partnerName}
        message={ownSlot === "B" ? ownLatest : partnerLatest}
        typing={typingBySlot.B}
        online={Boolean(presence?.B)}
        now={visibleNow}
      />
    </>
  );
}
