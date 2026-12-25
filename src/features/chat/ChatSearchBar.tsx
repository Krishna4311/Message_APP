import type { RefObject } from "react";
import { ArrowUp, ChevronDown, Search, X } from "lucide-react";
import { IconButton } from "../../components/IconButton";

export interface ChatSearchBarProps {
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  searchQuery: string;
  matchCount: number;
  matchIndex: number;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onQueryChange: (value: string) => void;
  onMoveMatch: (direction: number) => void;
  onClose: () => void;
  onLoadOlder?: () => void | Promise<void>;
}

export function ChatSearchBar({
  searchRef,
  query,
  searchQuery,
  matchCount,
  matchIndex,
  hasOlder,
  loadingOlder,
  onQueryChange,
  onMoveMatch,
  onClose,
  onLoadOlder,
}: ChatSearchBarProps) {
  return (
    <section className="search-panel" aria-label="Search messages">
      <div className="search-field">
        <Search size={19} aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          placeholder="Search messages"
          aria-label="Search messages"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            else if (event.key === "Enter")
              onMoveMatch(event.shiftKey ? -1 : 1);
          }}
        />
        <span className="search-count" role="status">
          {searchQuery
            ? matchCount
              ? `${Math.min(matchIndex + 1, matchCount)} of ${matchCount}`
              : "No results"
            : ""}
        </span>
      </div>
      <div className="search-buttons">
        <IconButton
          label="Previous result"
          disabled={matchCount === 0}
          onClick={() => onMoveMatch(-1)}
        >
          <ArrowUp size={19} />
        </IconButton>
        <IconButton
          label="Next result"
          disabled={matchCount === 0}
          onClick={() => onMoveMatch(1)}
        >
          <ChevronDown size={20} />
        </IconButton>
        <IconButton label="Close search" onClick={onClose}>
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
  );
}
