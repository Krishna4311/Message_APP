import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Bell,
  Download,
  LockKeyhole,
  LogOut,
  Monitor,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import type {
  DeviceItem,
  NotificationState,
  Theme,
} from "../../types/chat";
import { THEME_OPTIONS } from "../../lib/theme";

export interface SettingsViewProps {
  open: boolean;
  accountLabel: string;
  theme: Theme;
  devices?: DeviceItem[];
  notificationState?: NotificationState;
  storage?: { usedBytes: number; limitBytes: number };
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onThemeChange: (theme: Theme) => void;
  onLock: () => void;
  onSignOut: () => void;
  onToggleNotifications?: () => void | Promise<void>;
  onTestSound?: () => void;
  onRevokeDevice?: (id: string) => void | Promise<void>;
  onExport?: () => void | Promise<void>;
  onForgetDevice?: () => void | Promise<void>;
  onChangePin?: (
    oldPin: string,
    newPin: string,
    password: string,
  ) => void | boolean | Promise<void | boolean>;
}

type Confirmation =
  { action: "revoke"; device: DeviceItem } | { action: "export" | "forget" };

const notificationDescriptions: Record<NotificationState, string> = {
  enabled: "This browser receives a generic alert when a new message arrives.",
  disabled: "Get a discreet new-message alert on this browser.",
  denied:
    "Notifications are blocked. You can enable them in your browser settings.",
  unsupported:
    "Background alerts are unavailable in this browser. Your conversation still works.",
};

function readableBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function activityLabel(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `Last active ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date)}`;
}

export function SettingsView({
  open,
  accountLabel,
  theme,
  devices,
  notificationState,
  storage,
  busy,
  error,
  onClose,
  onThemeChange,
  onLock,
  onSignOut,
  onToggleNotifications,
  onTestSound,
  onRevokeDevice,
  onExport,
  onForgetDevice,
  onChangePin,
}: SettingsViewProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [oldPin, setOldPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [password, setPassword] = useState("");
  const [localError, setLocalError] = useState("");
  const [working, setWorking] = useState(false);
  const disabled = busy || working;
  const storagePercent =
    storage && storage.limitBytes > 0
      ? Math.min(
          100,
          Math.round((storage.usedBytes * 100) / storage.limitBytes),
        )
      : undefined;

  function resetPin() {
    setPinOpen(false);
    setOldPin("");
    setNewPin("");
    setConfirmPin("");
    setPassword("");
  }

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (open && !modal.open) {
      modal.showModal();
      closeButton.current?.focus();
    } else if (!open && modal.open) {
      modal.close();
      setConfirmation(null);
      resetPin();
      setLocalError("");
    }
  }, [open]);

  async function perform(action: () => void | Promise<void>) {
    setLocalError("");
    setWorking(true);
    try {
      await action();
    } catch {
      setLocalError("Could not complete that action. Please try again.");
    } finally {
      setWorking(false);
    }
  }

  async function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    setConfirmation(null);
    if (action.action === "revoke" && onRevokeDevice)
      await perform(() => onRevokeDevice(action.device.id));
    else if (action.action === "export" && onExport) await perform(onExport);
    else if (action.action === "forget" && onForgetDevice)
      await perform(onForgetDevice);
  }

  async function changePin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onChangePin) return;
    if (newPin !== confirmPin) {
      setLocalError("The new PINs do not match.");
      return;
    }
    setWorking(true);
    setLocalError("");
    try {
      const ok = (await onChangePin(oldPin, newPin, password)) !== false;
      if (ok) resetPin();
      else {
        setPassword("");
        setOldPin("");
      }
    } catch {
      setLocalError("Could not change your PIN. Please try again.");
      setPassword("");
      setOldPin("");
    } finally {
      setWorking(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        if (confirmation) setConfirmation(null);
        else onClose();
      }}
      onClick={(event) => {
        // Native dialog backdrop clicks target the <dialog> element itself.
        if (event.target === event.currentTarget) {
          if (confirmation) setConfirmation(null);
          else onClose();
        }
      }}
    >
      <div className="settings-heading">
        <div>
          <h2 id="settings-title">Settings</h2>
          <p>Manage this conversation and browser.</p>
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label="Close settings"
          onClick={onClose}
          ref={closeButton}
        >
          <X size={23} />
        </button>
      </div>
      <div className="settings-content">
        {(localError || error) && (
          <p role="alert" className="form-error">
            {localError || error}
          </p>
        )}
        <section
          className="settings-section"
          aria-labelledby="settings-account"
        >
          <h3 id="settings-account">Account</h3>
          <div className="settings-row account-summary">
            <div className="account-icon">
              <ShieldCheck size={22} />
            </div>
            <div>
              <strong>{accountLabel}</strong>
              <small>Approved member</small>
            </div>
          </div>
          <div className="settings-action-row">
            <button type="button" className="secondary-button" onClick={onLock}>
              <LockKeyhole size={18} /> Lock now
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={onSignOut}
            >
              <LogOut size={18} /> Sign out
            </button>
          </div>
        </section>
        <section
          className="settings-section"
          aria-labelledby="settings-devices"
        >
          <h3 id="settings-devices">Devices</h3>
          {devices === undefined ? (
            <p className="helper-text">Device information is unavailable.</p>
          ) : devices.length === 0 ? (
            <p className="helper-text">No active devices found.</p>
          ) : (
            <ul className="device-list">
              {devices.map((device) => (
                <li key={device.id} className="device-row">
                  {device.current ? (
                    <Monitor size={21} aria-hidden="true" />
                  ) : (
                    <Smartphone size={21} aria-hidden="true" />
                  )}
                  <div className="device-label">
                    <strong>
                      {device.label}
                      {device.current && (
                        <span className="device-current"> · This browser</span>
                      )}
                    </strong>
                    {activityLabel(device.lastActiveAt) && (
                      <small>{activityLabel(device.lastActiveAt)}</small>
                    )}
                    {device.revoked && <small>Access revoked</small>}
                  </div>
                  {!device.current && !device.revoked && onRevokeDevice && (
                    <button
                      type="button"
                      className="text-button danger-text"
                      disabled={disabled}
                      onClick={() =>
                        setConfirmation({ action: "revoke", device })
                      }
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section
          className="settings-section"
          aria-labelledby="settings-privacy"
        >
          <h3 id="settings-privacy">Privacy &amp; lock</h3>
          {onChangePin && (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={disabled}
                aria-expanded={pinOpen}
                onClick={() => {
                  if (pinOpen) resetPin();
                  else setPinOpen(true);
                }}
              >
                Change PIN
              </button>
              {pinOpen && (
                <form
                  className="pin-form"
                  onSubmit={(event) => void changePin(event)}
                >
                  <div className="field">
                    <label htmlFor="old-pin">Current PIN</label>
                    <input
                      id="old-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{6,32}"
                      maxLength={32}
                      required
                      autoComplete="off"
                      value={oldPin}
                      onChange={(event) =>
                        setOldPin(event.target.value.replace(/[^0-9]/g, ""))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="new-pin">New PIN</label>
                    <input
                      id="new-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{6,32}"
                      maxLength={32}
                      required
                      autoComplete="off"
                      value={newPin}
                      onChange={(event) =>
                        setNewPin(event.target.value.replace(/[^0-9]/g, ""))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="confirm-new-pin">Confirm new PIN</label>
                    <input
                      id="confirm-new-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{6,32}"
                      maxLength={32}
                      required
                      autoComplete="off"
                      value={confirmPin}
                      onChange={(event) =>
                        setConfirmPin(event.target.value.replace(/[^0-9]/g, ""))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="pin-password">Account password</label>
                    <input
                      id="pin-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={disabled}
                  >
                    Save PIN
                  </button>
                </form>
              )}
            </>
          )}
          {onForgetDevice && (
            <button
              type="button"
              className="text-button danger-text"
              disabled={disabled}
              onClick={() => setConfirmation({ action: "forget" })}
            >
              Forget this browser
            </button>
          )}
          <p className="helper-text">
            Your recovery code lets you read history on a newly enrolled
            browser. Keep a private backup.
          </p>
        </section>
        <section
          className="settings-section"
          aria-labelledby="settings-notifications"
        >
          <h3 id="settings-notifications">Notifications</h3>
          {notificationState ? (
            <div className="settings-row notification-row">
              <Bell size={21} aria-hidden="true" />
              <div className="setting-details">
                <strong>New-message alerts</strong>
                <small>{notificationDescriptions[notificationState]}</small>
              </div>
              {onToggleNotifications &&
                (notificationState === "enabled" ||
                  notificationState === "disabled") && (
                  <button
                    className="toggle-switch"
                    type="button"
                    role="switch"
                    aria-label="New-message alerts"
                    aria-checked={notificationState === "enabled"}
                    disabled={disabled}
                    onClick={() => void perform(onToggleNotifications)}
                  >
                    <span aria-hidden="true" />
                  </button>
                )}
            </div>
          ) : (
            <p className="helper-text">
              Notification settings are unavailable.
            </p>
          )}
          {notificationState === "enabled" && onTestSound && (
            <div className="settings-action-row">
              <button
                type="button"
                className="secondary-button"
                onClick={onTestSound}
              >
                Test sound
              </button>
            </div>
          )}
        </section>
        <section
          className="settings-section"
          aria-labelledby="settings-appearance"
        >
          <h3 id="settings-appearance">Appearance</h3>
          <fieldset className="theme-fieldset">
            <legend className="sr-only">Color theme</legend>
            {THEME_OPTIONS.map(({ value: option, label }) => (
              <label
                key={option}
                className={`theme-option ${theme === option ? "selected" : ""}`}
              >
                <input
                  type="radio"
                  name="theme"
                  value={option}
                  checked={theme === option}
                  onChange={() => onThemeChange(option)}
                />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
        </section>
        <section
          className="settings-section"
          aria-labelledby="settings-storage"
        >
          <h3 id="settings-storage">Storage &amp; backup</h3>
          {storage && storagePercent !== undefined && (
            <div className="storage-meter">
              <div>
                <strong>Voice storage</strong>
                <small>
                  {readableBytes(storage.usedBytes)} of{" "}
                  {readableBytes(storage.limitBytes)}
                </small>
              </div>
              <progress
                value={storagePercent}
                max={100}
                aria-label="Voice storage used"
              />
              <p>
                {storagePercent >= 90
                  ? "Voice storage is near its limit. Text messages can continue."
                  : storagePercent >= 85
                    ? "Voice storage needs maintenance. Review your encrypted backup and available capacity."
                    : storagePercent >= 70
                      ? "Storage is filling up. Review your backup."
                      : "Voice storage is within its limit."}
              </p>
            </div>
          )}
          {onExport && (
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => setConfirmation({ action: "export" })}
            >
              <Download size={18} /> Export conversation
            </button>
          )}
          <p className="helper-text">
            Keep your recovery code and encrypted backups in separate safe
            places.
          </p>
        </section>
        <section
          className="settings-section help-section"
          aria-labelledby="settings-help"
        >
          <h3 id="settings-help">Help</h3>
          <p>
            On a desktop, press Enter to send and Shift + Enter for a new line.
            On a phone, use the send button.
          </p>
          <p>
            You can search the messages you have loaded and load older messages
            from the conversation.
          </p>
        </section>
      </div>
      {confirmation && (
        <section
          className="settings-confirmation"
          role="alertdialog"
          aria-labelledby="confirm-title"
          aria-describedby="confirm-description"
        >
          <div>
            <h3 id="confirm-title">
              {confirmation.action === "revoke"
                ? "Revoke this device?"
                : confirmation.action === "forget"
                  ? "Forget this browser?"
                  : "Export readable messages?"}
            </h3>
            <p id="confirm-description">
              {confirmation.action === "revoke"
                ? `Remove access for ${confirmation.device.label}. Copies already saved on that device cannot be erased.`
                : confirmation.action === "forget"
                  ? "This browser will lose its saved access and keys. You will need your shared recovery code to reconnect."
                  : "The exported file contains readable conversation data. Store it securely."}
            </p>
          </div>
          <div className="settings-action-row">
            <button
              type="button"
              className="secondary-button"
              onClick={() => setConfirmation(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={disabled}
              onClick={() => void confirm()}
            >
              {confirmation.action === "revoke"
                ? "Revoke"
                : confirmation.action === "forget"
                  ? "Forget browser"
                  : "Export"}
            </button>
          </div>
        </section>
      )}
    </dialog>
  );
}
