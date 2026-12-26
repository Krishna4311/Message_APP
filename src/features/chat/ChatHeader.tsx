import { lazy, Suspense, type RefObject } from "react";
import { Ellipsis, LockKeyhole, Search, Settings } from "lucide-react";
import { AppMark } from "../../components/AppMark";
import { IconButton } from "../../components/IconButton";
import type { Connection } from "../../types/chat";

const PersonaMobile = lazy(() =>
  import("../personas/PersonaMobile").then((mod) => ({
    default: mod.PersonaMobile,
  })),
);

const CONNECTION_LABELS: Record<Connection, string> = {
  online: "Connected",
  connecting: "Connecting…",
  offline: "Offline",
};

export interface ChatHeaderProps {
  partnerName: string;
  connection: Connection;
  partnerStatus?: string | null;
  partnerFocused?: boolean;
  presence?: { A: boolean; B: boolean };
  isWideDesktop: boolean;
  searchOpen: boolean;
  searchButtonRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDetailsElement | null>;
  onToggleSearch: () => void;
  onSettings: () => void;
  onLock: () => void;
}

export function ChatHeader({
  partnerName,
  connection,
  partnerStatus,
  partnerFocused,
  presence,
  isWideDesktop,
  searchOpen,
  searchButtonRef,
  menuRef,
  onToggleSearch,
  onSettings,
  onLock,
}: ChatHeaderProps) {
  return (
    <header
      className="chat-header"
      aria-label={`${partnerName} conversation`}
    >
      <div className="chat-identity">
        <AppMark className="header-mark" />
        <div className="chat-heading">
          <h1>{partnerName}</h1>
          <p
            className={`connection-label ${connection === "offline" ? "connection-offline" : partnerFocused ? "connection-online" : partnerStatus ? "connection-away" : `connection-${connection}`}`}
            title={`${partnerName} — ${connection === "offline" ? CONNECTION_LABELS.offline : (partnerStatus ?? CONNECTION_LABELS[connection])}`}
          >
            <span className="connection-dot" aria-hidden="true" />
            <span className="connection-text">
              {connection === "offline"
                ? CONNECTION_LABELS.offline
                : (partnerStatus ?? CONNECTION_LABELS[connection])}
            </span>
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
          onClick={onToggleSearch}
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
  );
}
