import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  ArrowRight,
  Copy,
  Eye,
  EyeOff,
  LockKeyhole,
  LogOut,
} from "lucide-react";
import { AppMark } from "../../components/AppMark";
import { IconButton } from "../../components/IconButton";
import type { AuthInput, AuthStage } from "../../components/uiTypes";

export interface AuthViewProps {
  stage: AuthStage;
  accountLabel?: string;
  busy?: boolean;
  error?: string;
  onSubmit: (input: AuthInput) => Promise<void> | void;
  onSignOut?: () => void;
  canCreateKey?: boolean;
  generatedCode?: string;
  onGenerateKey?: () => void;
  onConfirmGeneratedKey?: () => void;
}

const headings: Record<
  AuthStage,
  { title: string; description: string; action: string }
> = {
  "sign-in": {
    title: "Sign in",
    description:
      "Enter your account details to access your private conversation.",
    action: "Continue",
  },
  unlock: {
    title: "Unlock",
    description: "Use your PIN to open your conversation on this browser.",
    action: "Unlock conversation",
  },
  "create-pin": {
    title: "Create your PIN",
    description:
      "Choose a PIN of at least six digits to unlock your conversation on your devices.",
    action: "Save PIN",
  },
  "recover-key": {
    title: "Connect this browser",
    description:
      "Enter your shared recovery code to read and send encrypted messages.",
    action: "Connect browser",
  },
};

export function AuthView({
  stage,
  accountLabel,
  busy,
  error,
  onSubmit,
  onSignOut,
  canCreateKey,
  generatedCode,
  onGenerateKey,
  onConfirmGeneratedKey,
}: AuthViewProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [code, setCode] = useState("");
  const [visible, setVisible] = useState(false);
  const [retained, setRetained] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState("");
  const info = headings[stage];

  useEffect(() => {
    setPassword("");
    setPin("");
    setConfirmPin("");
    setCode("");
    setVisible(false);
    setRetained(false);
    setCopied(false);
    setLocalError("");
  }, [stage, generatedCode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError("");
    if (stage === "create-pin" && pin !== confirmPin) {
      setLocalError("The PINs do not match.");
      return;
    }
    try {
      switch (stage) {
        case "sign-in":
          await onSubmit({ stage, email: email.trim(), password });
          break;
        case "unlock":
          await onSubmit({ stage, pin });
          break;
        case "create-pin":
          await onSubmit({ stage, pin, password });
          break;
        case "recover-key":
          await onSubmit({ stage, code: code.trim() });
          break;
      }
    } catch {
      setLocalError("Could not continue. Please try again.");
    } finally {
      setPassword("");
      setPin("");
      setConfirmPin("");
      // Keep recovery code on submit error so users can fix a single typo
      // instead of re-entering all 54 characters. (Stage switch still clears it.)
    }
  }

  async function copyCode() {
    if (!generatedCode) return;
    try {
      await navigator.clipboard.writeText(generatedCode);
      setCopied(true);
    } catch {
      setLocalError("Select the recovery code and copy it manually.");
    }
  }

  const isPassword = stage === "sign-in" || stage === "create-pin";
  const isPin = stage === "unlock" || stage === "create-pin";
  const isRecovery = stage === "recover-key";
  return (
    <main className="auth-shell">
      <div className="auth-column">
        <header className="auth-brand">
          <AppMark />
          <span>Message Grid</span>
        </header>
        <section className="auth-panel" aria-labelledby="auth-title">
          <h1 id="auth-title">
            {generatedCode ? "Save your recovery code" : info.title}
          </h1>
          <p className="auth-description">
            {generatedCode
              ? "Keep this code somewhere safe and share it privately with the other member. You will need it on a new browser."
              : info.description}
          </p>
          {accountLabel && stage !== "sign-in" && (
            <p className="account-label">{accountLabel}</p>
          )}
          {generatedCode ? (
            <div className="auth-form">
              <label htmlFor="generated-code">Recovery code</label>
              <div className="secret-code-field">
                <textarea
                  id="generated-code"
                  readOnly
                  rows={3}
                  value={generatedCode}
                />
                <IconButton
                  label="Copy recovery code"
                  onClick={() => void copyCode()}
                >
                  <Copy size={20} />
                </IconButton>
              </div>
              {copied && (
                <p role="status" className="helper-text">
                  Recovery code copied.
                </p>
              )}
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={retained}
                  onChange={(e) => setRetained(e.target.checked)}
                />
                <span>I saved my recovery code in a secure place.</span>
              </label>
              <button
                className="primary-button"
                type="button"
                disabled={!retained || busy}
                onClick={onConfirmGeneratedKey}
              >
                {busy ? "Saving…" : "Save and continue"}{" "}
                <ArrowRight size={19} />
              </button>
            </div>
          ) : (
            <form
              className="auth-form"
              onSubmit={(event) => void submit(event)}
            >
              {stage === "sign-in" && (
                <div className="field">
                  <label htmlFor="email">Email address</label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                    disabled={busy}
                  />
                </div>
              )}
              {isPassword && (
                <div className="field">
                  <label htmlFor="password">
                    {stage === "create-pin"
                      ? "Confirm account password"
                      : "Password"}
                  </label>
                  <div className="secret-input">
                    <input
                      id="password"
                      name="password"
                      type={visible ? "text" : "password"}
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      disabled={busy}
                    />
                    <IconButton
                      label={visible ? "Hide password" : "Show password"}
                      onClick={() => setVisible(!visible)}
                    >
                      {visible ? <EyeOff size={19} /> : <Eye size={19} />}
                    </IconButton>
                  </div>
                </div>
              )}
              {isPin && (
                <div className="field">
                  <label htmlFor="pin">
                    {stage === "create-pin" ? "New PIN" : "PIN"}
                  </label>
                  <input
                    id="pin"
                    name="pin"
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6,32}"
                    maxLength={32}
                    autoComplete="off"
                    value={pin}
                    onChange={(event) =>
                      setPin(event.target.value.replace(/[^0-9]/g, ""))
                    }
                    required
                    disabled={busy}
                  />
                  {stage === "create-pin" && (
                    <p className="helper-text">
                      6–32 digits, using numbers 0–9.
                    </p>
                  )}
                </div>
              )}
              {stage === "create-pin" && (
                <div className="field">
                  <label htmlFor="confirm-pin">Confirm PIN</label>
                  <input
                    id="confirm-pin"
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6,32}"
                    maxLength={32}
                    autoComplete="off"
                    value={confirmPin}
                    onChange={(event) =>
                      setConfirmPin(event.target.value.replace(/[^0-9]/g, ""))
                    }
                    required
                    disabled={busy}
                  />
                </div>
              )}
              {isRecovery && (
                <div className="field">
                  <label htmlFor="recovery-code">Recovery code</label>
                  <textarea
                    id="recovery-code"
                    autoComplete="off"
                    spellCheck={false}
                    rows={3}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    required
                    disabled={busy}
                  />
                  <p className="helper-text">
                    The code starts with MG1. It stays in this browser.
                  </p>
                </div>
              )}
              <button className="primary-button" type="submit" disabled={busy}>
                {busy ? "Please wait…" : info.action}{" "}
                {stage === "unlock" ? (
                  <LockKeyhole size={18} />
                ) : (
                  <ArrowRight size={19} />
                )}
              </button>
              {isRecovery && canCreateKey && onGenerateKey && (
                <div className="alternative-action">
                  <p>Setting up the conversation for the first time?</p>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={onGenerateKey}
                    disabled={busy}
                  >
                    Create recovery code
                  </button>
                </div>
              )}
            </form>
          )}
          {(localError || error) && (
            <p role="alert" className="form-error">
              {localError || error}
            </p>
          )}
          {onSignOut && stage !== "sign-in" && (
            <button
              className="text-button auth-signout"
              type="button"
              onClick={onSignOut}
            >
              <LogOut size={17} /> Sign out
            </button>
          )}
        </section>
        <footer className="auth-footer">
          <LockKeyhole size={15} /> Private conversation for two
        </footer>
      </div>
    </main>
  );
}
