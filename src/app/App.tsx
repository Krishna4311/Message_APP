import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { createMessengerClient } from "../lib/supabase/client";
import { ApiError, makeApi, type MessengerApi } from "../lib/supabase/api";
import type { Profile, KeyCheck } from "../lib/supabase/contracts";
import {
  createKeyCheck,
  generateRecoveryCode,
  importRecoveryCode,
  verifyKeyCheck,
  type Envelope,
  type RoomKeys,
} from "../lib/crypto/envelope";
import {
  forgetRoomKeys,
  loadRoomKeys,
  saveRoomKeys,
} from "../lib/crypto/keyStore";
import { clearUserOutbox } from "../lib/storage/outbox";
import { AuthView } from "../features/auth/AuthView";
import type { AuthInput } from "../components/uiTypes";
import { disableNotifications } from "../lib/notifications";

const Conversation = lazy(() =>
  import("./Conversation").then((mod) => ({ default: mod.Conversation })),
);

type Stage =
  "checking" | "sign-in" | "unlock" | "create-pin" | "recover-key" | "chat";
const checkEnvelope = (check: KeyCheck): Envelope => ({
  version: check.encryption_version,
  keyVersion: check.key_version,
  iv: check.iv,
  ciphertext: check.ciphertext,
});

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; isChunkError: boolean }
> {
  state = { hasError: false, isChunkError: false };
  static getDerivedStateFromError(error: unknown) {
    const message = error instanceof Error ? error.message : "";
    const isChunkError =
      /ChunkLoadError|Loading chunk|dynamically imported module|Failed to fetch/i.test(
        message,
      );
    return { hasError: true, isChunkError };
  }
  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="auth-shell">
        <div className="auth-column">
          <section className="auth-panel" role="alert">
            <h1>{this.state.isChunkError ? "Update ready" : "Something went wrong"}</h1>
            <p className="auth-description">
              {this.state.isChunkError
                ? "A newer version of the app was published. Reload to continue safely."
                : "The screen encountered an unexpected issue. Your saved messages are safe."}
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

export function App() {
  const config = useMemo(() => {
    try {
      const client = createMessengerClient();
      return client
        ? { api: makeApi(client), error: undefined }
        : { api: null, error: "Set up the local Supabase project to sign in." };
    } catch {
      return { api: null, error: "The application configuration is invalid." };
    }
  }, []);
  if (!config.api)
    return (
      <AppErrorBoundary>
        <AuthView
          stage="sign-in"
          busy
          error={config.error}
          onSubmit={() => undefined}
        />
      </AppErrorBoundary>
    );
  return (
    <AppErrorBoundary>
      <AuthenticatedApp api={config.api} />
    </AppErrorBoundary>
  );
}
function AuthenticatedApp({ api }: { api: MessengerApi }) {
  const [stage, setStage] = useState<Stage>("checking"),
    [profile, setProfile] = useState<Profile | null>(null),
    [keys, setKeys] = useState<RoomKeys | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>(),
    [check, setCheck] = useState<KeyCheck | null>(null),
    [generatedCode, setGeneratedCode] = useState<string>(),
    [updateWorker, setUpdateWorker] = useState<ServiceWorker | null>(null);
  const session = useRef<Session | null>(null),
    state = useRef<Stage>("checking"),
    bus = useRef<BroadcastChannel | null>(null),
    generation = useRef(0),
    expiry = useRef<number>(0),
    lastAction = useRef(Date.now()),
    hiddenAt = useRef(0),
    lastRenew = useRef(0),
    lockPending = useRef(false);
  const go = useCallback((next: Stage) => {
    state.current = next;
    setStage(next);
    history.replaceState(null, "", next === "chat" ? "/chat" : "/");
  }, []);
  const clearPrivate = useCallback(() => {
    generation.current++;
    setKeys(null);
    setCheck(null);
    setGeneratedCode(undefined);
    setError(undefined);
  }, []);
  const lock = useCallback(
    (reason?: string) => {
      clearPrivate();
      if (reason) setError(reason);
      go(session.current ? "unlock" : "sign-in");
      lockPending.current = true;
      bus.current?.postMessage({ type: "lock" });
      if (session.current)
        void api
          .lock()
          .then(() => {
            lockPending.current = false;
          })
          .catch(() => {
            setError("Reconnect to complete the server lock.");
          });
    },
    [api, clearPrivate, go],
  );
  const verifySession = useCallback(
    async (current: Session | null, lockFirst: boolean) => {
      const ticket = ++generation.current;
      session.current = current;
      if (!current) {
        clearPrivate();
        setProfile(null);
        go("sign-in");
        return;
      }
      try {
        const { data, error: authError } = await api.client.auth.getUser();
        if (authError?.name === "AuthRetryableFetchError")
          throw new ApiError("connection", "Connect to unlock.", true);
        if (authError || !data.user)
          throw new Error("Session could not be verified. Sign in again.");
        if (ticket !== generation.current) return;
        if (lockFirst) {
          await api.lock();
          bus.current?.postMessage({ type: "lock" });
        }
        const next = await api.profile();
        if (ticket !== generation.current) return;
        setProfile(next);
        go(next.pin_enrolled ? "unlock" : "create-pin");
        setError(undefined);
      } catch (value) {
        if (ticket === generation.current) {
          clearPrivate();
          setProfile(null);
          if (
            !navigator.onLine ||
            (value instanceof ApiError && value.retryable)
          ) {
            // Preserve the cached identity while masked. A server lock and PIN
            // verification must succeed before private state can be loaded again.
            lockPending.current = true;
            go("unlock");
            setError("Offline — connect to unlock.");
            return;
          }
          go("sign-in");
          setError(value instanceof Error ? value.message : "Sign in again.");
        }
      }
    },
    [api, clearPrivate, go],
  );
  useEffect(() => {
    let disposed = false;
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("message-grid-session");
    bus.current = channel;
    if (channel)
      channel.onmessage = (event) => {
        if (event.data?.type === "lock") {
          clearPrivate();
          if (session.current) go("unlock");
        }
        if (event.data?.type === "logout") {
          clearPrivate();
          session.current = null;
          setProfile(null);
          go("sign-in");
        }
      };
    void api.client.auth.getSession().then(({ data }) => {
      if (!disposed) void verifySession(data.session, true);
    });
    const subscription = api.client.auth.onAuthStateChange((event, next) => {
      if (disposed || event === "INITIAL_SESSION") return;
      if (event === "SIGNED_OUT") {
        session.current = null;
        clearPrivate();
        setProfile(null);
        go("sign-in");
        return;
      }
      if (next && session.current?.user.id !== next.user.id)
        window.setTimeout(() => {
          if (!disposed) void verifySession(next, false);
        }, 0);
      else if (next) session.current = next;
    });
    return () => {
      disposed = true;
      subscription.data.subscription.unsubscribe();
      channel?.close();
      bus.current = null;
    };
  }, [api, verifySession, clearPrivate, go]);
  const finishUnlock = useCallback(async () => {
    const ticket = generation.current;
    const next = await api.profile();
    if (!next.unlocked || !next.expires_at)
      throw new Error("Session is locked. Try again.");
    if (ticket !== generation.current) return;
    setProfile(next);
    expiry.current = Date.parse(next.expires_at);
    lastAction.current = Date.now();
    lastRenew.current = Date.now();
    const keyCheck = await api.keyCheck();
    if (ticket !== generation.current) return;
    setCheck(keyCheck);
    if (keyCheck) {
      const stored = await loadRoomKeys(next.user_id).catch(() => null);
      if (stored && (await verifyKeyCheck(stored, checkEnvelope(keyCheck)))) {
        if (ticket === generation.current) {
          setKeys(stored);
          go("chat");
        }
        return;
      }
    }
    if (ticket === generation.current) go("recover-key");
  }, [api, go]);
  const unlock = useCallback(
    async (input: AuthInput) => {
      if (busy) return;
      setBusy(true);
      setError(undefined);
      const ticket = generation.current;
      try {
        if (input.stage === "sign-in") {
          const { data, error: signInError } =
            await api.client.auth.signInWithPassword({
              email: input.email,
              password: input.password,
            });
          if (signInError || !data.session)
            throw new Error("Check your email and password.");
          await verifySession(data.session, false);
          return;
        }
        if (input.stage === "unlock" || input.stage === "create-pin") {
          if (lockPending.current) {
            await api.lock();
            lockPending.current = false;
          }
          await api.unlock(
            input.stage === "unlock"
              ? { action: "unlock", pin: input.pin }
              : { action: "enroll", pin: input.pin, password: input.password },
          );
          if (ticket === generation.current) await finishUnlock();
          return;
        }
        if (input.stage === "recover-key") {
          if (!profile || !check)
            throw new Error("Create the conversation recovery key first.");
          const recovered = await importRecoveryCode(input.code);
          if (!(await verifyKeyCheck(recovered, checkEnvelope(check))))
            throw new Error(
              "This recovery code does not match the conversation.",
            );
          if (ticket !== generation.current) return;
          await saveRoomKeys(profile.user_id, recovered).catch(() => undefined);
          if (ticket === generation.current) {
            setKeys(recovered);
            go("chat");
          }
        }
      } catch (value) {
        if (ticket === generation.current)
          setError(
            value instanceof Error
              ? value.message
              : "Could not complete the request.",
          );
      } finally {
        setBusy(false);
      }
    },
    [api, busy, check, finishUnlock, go, profile, verifySession],
  );
  const generate = useCallback(() => {
    void generateRecoveryCode()
      .then(setGeneratedCode)
      .catch(() => setError("Could not generate a recovery code."));
  }, []);
  const confirmGenerated = useCallback(async () => {
    if (!generatedCode || !profile || check || busy) return;
    const ticket = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const recovered = await importRecoveryCode(generatedCode);
      const saved = await api.enrollKey(await createKeyCheck(recovered));
      if (ticket !== generation.current) return;
      if (!(await verifyKeyCheck(recovered, checkEnvelope(saved)))) {
        setCheck(saved);
        setGeneratedCode(undefined);
        throw new Error(
          "The other participant created the recovery code. Ask them for it.",
        );
      }
      await saveRoomKeys(profile.user_id, recovered).catch(() => undefined);
      if (ticket === generation.current) {
        setGeneratedCode(undefined);
        setKeys(recovered);
        go("chat");
      }
    } catch (value) {
      if (ticket === generation.current)
        setError(
          value instanceof Error
            ? value.message
            : "Could not enroll recovery code.",
        );
    } finally {
      setBusy(false);
    }
  }, [api, busy, check, generatedCode, go, profile]);
  useEffect(() => {
    const interaction = () => {
      if (state.current === "chat" || state.current === "recover-key")
        lastAction.current = Date.now();
    };
    const visibility = () => {
      if (document.hidden) {
        hiddenAt.current = Date.now();
        return;
      }
      if (
        hiddenAt.current &&
        Date.now() - hiddenAt.current > 5 * 60_000 &&
        (state.current === "chat" || state.current === "recover-key")
      ) {
        lock();
        return;
      }
      hiddenAt.current = 0;
      if (state.current === "chat" || state.current === "recover-key")
        void api
          .profile()
          .then((next) => {
            if (!next.unlocked)
              lock("Your unlock session ended. Enter your PIN to continue.");
          })
          .catch((value) => {
            // Keep the unlocked view intact across brief mobile network blips;
            // only lock when authorization actually failed or the grant expired.
            if (value instanceof ApiError && value.code === "locked") {
              lock("Your unlock session ended. Enter your PIN to continue.");
            }
          });
    };
    const timer = window.setInterval(() => {
      if (state.current !== "chat" && state.current !== "recover-key") return;
      const now = Date.now();
      if (
        now >= expiry.current ||
        now - lastAction.current >= 30 * 60_000 ||
        (document.hidden &&
          hiddenAt.current &&
          now - hiddenAt.current >= 5 * 60_000)
      ) {
        lock("Your unlock session ended. Enter your PIN to continue.");
        return;
      }
      if (
        !document.hidden &&
        now - lastRenew.current >= 60_000 &&
        lastAction.current > lastRenew.current
      ) {
        lastRenew.current = now;
        void api
          .renew()
          .then((value) => {
            if (!value)
              lock("Your unlock session ended. Enter your PIN to continue.");
            else expiry.current = Date.parse(value);
          })
          .catch(() => {
            /* offline remains usable until grant expires */
          });
      }
    }, 1000);
    const pushed = (event: MessageEvent) => {
      if (
        event.data?.type === "push-open" &&
        (state.current === "chat" || state.current === "recover-key")
      )
        lock();
    };
    navigator.serviceWorker?.addEventListener("message", pushed);
    const online = () => {
      if (lockPending.current && session.current)
        void api
          .lock()
          .then(() => {
            lockPending.current = false;
          })
          .catch(() => undefined);
    };
    window.addEventListener("pointerdown", interaction);
    window.addEventListener("keydown", interaction);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", interaction);
      window.removeEventListener("keydown", interaction);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visibility);
      navigator.serviceWorker?.removeEventListener("message", pushed);
    };
  }, [api, lock]);
  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    let refreshing = false;
    const onController = () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onController);
    void navigator.serviceWorker
      .getRegistration()
      .then((registration) => {
        if (!registration) return;
        if (registration.waiting && navigator.serviceWorker.controller) {
          setUpdateWorker(registration.waiting);
        }
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (
              installing.state === "installed" &&
              navigator.serviceWorker.controller
            ) {
              setUpdateWorker(installing);
            }
          });
        });
      })
      .catch(() => undefined);
    return () => {
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        onController,
      );
    };
  }, []);
  const applyUpdate = useCallback(() => {
    updateWorker?.postMessage({ type: "SKIP_WAITING" });
  }, [updateWorker]);
  const signOut = useCallback(
    async (forget = false) => {
      const userId = session.current?.user.id;
      clearPrivate();
      go("sign-in");
      setBusy(true);
      try {
        if (userId) {
          await disableNotifications(api).catch(() => undefined);
          await api.lock().catch(() => undefined);
          if (forget) {
            await forgetRoomKeys(userId);
            await clearUserOutbox(userId).catch(() => undefined);
          }
        }
        await api.client.auth.signOut({ scope: "local" });
        session.current = null;
        setProfile(null);
        bus.current?.postMessage({ type: "logout" });
      } catch {
        setError("Sign out could not be completed. Reconnect and try again.");
      } finally {
        setBusy(false);
      }
    },
    [api, clearPrivate, go],
  );
  const updateBanner = updateWorker ? (
    <div className="sw-update-banner" role="status">
      <span>New update available.</span>
      <button type="button" className="text-button" onClick={applyUpdate}>
        Refresh
      </button>
    </div>
  ) : null;
  if (stage === "checking")
    return (
      <main className="app-loading" role="status">
        Checking your session…
      </main>
    );
  if (stage === "chat" && profile && keys)
    return (
      <>
        {updateBanner}
        <Suspense
          fallback={
            <main className="app-loading" role="status">
              Opening conversation…
            </main>
          }
        >
          <Conversation
            api={api}
            profile={profile}
            keys={keys}
            onLock={lock}
            onSignOut={() => void signOut()}
            onForget={() => void signOut(true)}
          />
        </Suspense>
      </>
    );
  return (
    <>
      {updateBanner}
      <AuthView
        stage={stage === "chat" ? "unlock" : stage}
        accountLabel={profile?.display_name}
        busy={busy}
        error={error}
        onSubmit={unlock}
        onSignOut={session.current ? () => void signOut() : undefined}
        canCreateKey={stage === "recover-key" && !check}
        generatedCode={generatedCode}
        onGenerateKey={generate}
        onConfirmGeneratedKey={() => void confirmGenerated()}
      />
    </>
  );
}
