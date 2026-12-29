import { useEffect, useRef, useState } from "react";
import { LaunchScreen } from "../../src/components/LaunchScreen";
import type { Theme } from "../../src/types/chat";
import "@fontsource-variable/manrope";
import { createRoot } from "react-dom/client";
import { ChatView } from "../../src/features/chat/ChatView";
import type { ChatMessage } from "../../src/types/chat";
import "../../src/styles/index.css";
import { ThemePicker } from "../../src/features/settings/ThemePicker";
import { THEME_OPTIONS, watchThemeColor } from "../../src/lib/theme";

const review = import.meta.env.MODE === "ui-preview";
const params = new URLSearchParams(window.location.search);
function previewTheme(): Theme {
  const value = new URLSearchParams(location.search).get("theme");
  return (
    THEME_OPTIONS.find((option) => option.value === value)?.value ??
    (review ? "asura" : "light")
  );
}
const ownSlot = params.get("viewer") === "B" ? "B" : "A";
const ownName = ownSlot === "A" ? "Asura" : "Partner";
const partnerName = ownSlot === "A" ? (review ? "Azure" : "Partner") : "Asura";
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

function PreviewOptions({
  close,
  replay,
}: {
  close: () => void;
  replay: () => void;
}) {
  const [theme, setTheme] = useState(previewTheme);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  function selectTheme(theme: Theme) {
    setTheme(theme);
    document.documentElement.dataset.theme = theme;
    const url = new URL(window.location.href);
    url.searchParams.set("theme", theme);
    history.replaceState(null, "", url);
  }
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-label="Local preview"
      onCancel={close}
    >
      <div className="settings-content">
        <section className="settings-section">
          <h2>Local preview</h2>
          <ThemePicker theme={theme} onChange={selectTheme} />
          <button type="button" className="primary-button" onClick={replay}>
            Replay launch
          </button>
          <button type="button" className="text-button" onClick={close}>
            Back to chat
          </button>
        </section>
      </div>
    </dialog>
  );
}

function Fixture() {
  const [messages, setMessages] = useState(initial);
  const [locked, setLocked] = useState(false);
  const [draft, setDraft] = useState("");
  const [launch, setLaunch] = useState(review);
  const [options, setOptions] = useState(false);
  useEffect(() => {
    if (!launch) return;
    // Only the synthetic preview holds the frame for review.
    const id = window.setTimeout(() => setLaunch(false), 1450);
    return () => window.clearTimeout(id);
  }, [launch]);
  if (launch) return <LaunchScreen status="Opening preview…" />;
  if (locked)
    return (
      <main className="auth-shell">
        <div className="auth-panel">
          <h1>Conversation locked</h1>
          {review && (
            <button
              type="button"
              className="primary-button"
              onClick={() => setLocked(false)}
            >
              Return to preview
            </button>
          )}
        </div>
      </main>
    );
  return (
    <>
      <ChatView
        ownName={ownName}
        ownSlot={ownSlot}
        partnerName={partnerName}
        messages={messages}
        connection="online"
        draft={draft}
        onDraftChange={setDraft}
        onSettings={() => setOptions(true)}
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
      {review && options && (
        <PreviewOptions
          close={() => setOptions(false)}
          replay={() => {
            setOptions(false);
            setLaunch(true);
          }}
        />
      )}
    </>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Fixture root missing");
document.documentElement.dataset.theme = previewTheme();
if (review) {
  watchThemeColor(root);
  document.title = "Message Grid · Local preview";
}
createRoot(root).render(<Fixture />);
