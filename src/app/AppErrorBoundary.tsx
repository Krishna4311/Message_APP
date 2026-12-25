import { Component, type ReactNode } from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  errorCode: string;
}

const CHUNK_ERROR =
  /ChunkLoadError|Loading chunk|dynamically imported module|Failed to fetch|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i;

/** Returns only a safe error class / React error code — never message text or
 * conversation data — so unexpected issues can be diagnosed without leaks. */
function safeErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  const reactCode = error.message.match(/Minified React error #(\d+)/)?.[1];
  if (reactCode) return `React#${reactCode}`;
  return /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name)
    ? error.name
    : "RuntimeError";
}

export class AppErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    isChunkError: false,
    errorCode: "",
  };
  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : "";
    return {
      hasError: true,
      isChunkError: CHUNK_ERROR.test(message),
      errorCode: safeErrorCode(error),
    };
  }
  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="auth-shell">
        <div className="auth-column">
          <section className="auth-panel" role="alert">
            <h1>
              {this.state.isChunkError
                ? "Update ready"
                : "Something went wrong"}
            </h1>
            <p className="auth-description">
              {this.state.isChunkError
                ? "A newer version of the app was published. Reload to continue safely."
                : `The screen encountered an unexpected issue (${this.state.errorCode}). Your saved messages are safe.`}
            </p>
            <button
              type="button"
              className="primary-button"
              onClick={() => window.location.reload()}
            >
              Reload app
            </button>
          </section>
        </div>
      </main>
    );
  }
}
