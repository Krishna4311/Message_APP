import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatView } from "../../src/features/chat/ChatView";
import type { ChatMessage } from "../../src/components/uiTypes";
import "../../src/styles/app.css";
import { THEME_OPTIONS } from "../../src/lib/theme";

const params = new URLSearchParams(window.location.search);
const ownSlot = params.get("viewer") === "B" ? "B" : "A";
const ownName = ownSlot === "A" ? "Asura" : "Partner";
const partnerName = ownSlot === "A" ? "Partner" : "Asura";
const samples = [
  { slot: "A", text: "Look at the new sky tonight! 🌙" },
  { slot: "B", text: "Let's build something together. 💙" },
  { slot: "A", text: "I saved a little spot for us." },
  { slot: "B", text: "Perfect! தமிழில் வணக்கம் ✨" },
];
const initial: ChatMessage[] = params.has("empty")
  ? []
  : samples.map((sample, index) => ({
      id: `synthetic-${index + 1}`,
      seq: index + 1,
      mine: sample.slot === ownSlot,
      senderName: sample.slot === ownSlot ? ownName : partnerName,
      kind: "text",
      text: sample.text,
      createdAt: new Date(
        Date.now() - (samples.length - index) * 3500,
      ).toISOString(),
      status: sample.slot === ownSlot ? "read" : undefined,
    }));

if (params.has("voices")) {
  for (const mine of [true, false]) {
    initial.push({
      id: `synthetic-voice-${mine ? "own" : "partner"}`,
      seq: initial.length + 1,
      mine,
      senderName: mine ? ownName : partnerName,
      kind: "audio",
      durationMs: 8000,
      createdAt: new Date().toISOString(),
      status: mine ? "read" : undefined,
    });
  }
}

function Fixture() {
  const [messages, setMessages] = useState(initial);
  const [locked, setLocked] = useState(false);
  const [draft, setDraft] = useState("");
  if (locked) return <main>Conversation locked</main>;
  return (
    <ChatView
      ownName={ownName}
      ownSlot={ownSlot}
      partnerName={partnerName}
      messages={messages}
      connection="online"
      draft={draft}
      onDraftChange={setDraft}
      onSettings={() => undefined}
      onLock={() => setLocked(true)}
      onLoadAudio={params.has("voices") ? async () => new Blob() : undefined}
      onSendVoice={params.has("voices") ? () => true : undefined}
      onSendText={(text) => {
        setMessages((previous) => [
          ...previous,
          {
            id: `synthetic-${previous.length + 1}`,
            seq: previous.length + 1,
            senderName: ownName,
            mine: true,
            kind: "text",
            createdAt: new Date().toISOString(),
            text,
            status: "sent",
          },
        ]);
        return true;
      }}
    />
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Fixture root missing");
document.documentElement.dataset.theme =
  THEME_OPTIONS.find(({ value }) => value === params.get("theme"))?.value ??
  "light";
createRoot(root).render(<Fixture />);
