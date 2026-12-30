import { useEffect, useRef, useState, type FormEvent } from "react";
import { Hash } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PinStatus, WorkspacePin, WorkspaceSecurity } from "./workspaceSecurity";

function usePinStatus(pin: WorkspacePin) {
  const [status, setStatus] = useState<PinStatus>();
  useEffect(() => {
    let active = true;
    void pin.inspect().then(
      (next) => { if (active) setStatus(next); },
      () => { if (active) setStatus("unavailable"); },
    );
    return () => { active = false; };
  }, [pin]);
  return [status, setStatus] as const;
}

const pinInput = {
  type: "password",
  inputMode: "numeric",
  autoComplete: "off",
  pattern: "[0-9]{6,8}",
  required: true,
} as const;

export function PinUnlock({ pin, busy, error, canFocus, onSubmit }: {
  canFocus: boolean;
  pin: WorkspacePin;
  busy: boolean;
  error: string | null;
  onSubmit: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = usePinStatus(pin);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (error === "workspace_pin_blocked") setStatus("blocked");
    if (error === "workspace_pin_unavailable") setStatus("unavailable");
    if (error === "workspace_pin_incorrect" && !busy) field.current?.focus();
  }, [busy, error, setStatus]);

  useEffect(() => {
    if (busy && field.current) field.current.value = "";
  }, [busy]);
  if (status === "blocked" || status === "unavailable") {
    return <p className="security-notice" role="status">
      {t(status === "blocked" ? "security.pinBlocked" : "security.pinUnavailable")}
    </p>;
  }
  if (status !== "enabled") return null;
  return (
    <form className="security-unlock-form pin-unlock" data-testid="pin-unlock"
      onSubmit={(event) => {
        event.preventDefault();
        if (!field.current || busy) return;
        const value = field.current.value;
        field.current.value = "";
        onSubmit(value);
      }}>
      <label htmlFor="workspace-unlock-pin">{t("security.pinTitle")}</label>
      <div className="security-password-input">
        <Hash aria-hidden="true" size={16} />
        <input {...pinInput} ref={field} id="workspace-unlock-pin" autoFocus={canFocus} disabled={busy}
          placeholder={t("security.pinHint")} />
      </div>
      {(error === "workspace_pin_incorrect" || error === "workspace_pin_format") && (
        <span className="security-error" role="alert">
          {t(error === "workspace_pin_format" ? "security.pinHint" : "security.pinIncorrect")}
        </span>
      )}
      <button className="primary-button" type="submit" disabled={busy}>
        {t("security.pinUnlock")}
      </button>
    </form>
  );
}

interface PinSettingsProps {
  security: WorkspaceSecurity;
  pin: WorkspacePin;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  notify: (message: string) => void;
}

export function PinSettings({ security, pin, busy, setBusy, notify }: PinSettingsProps) {
  const { t } = useTranslation();
  const [status, setStatus] = usePinStatus(pin);
  const [mode, setMode] = useState<"set" | "disable" | null>(null);
  const [message, setMessage] = useState("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (!status || status === "unsupported") return null;
  const configured = status !== "disabled";
  const action = configured ? t("security.pinChange") : t("security.pinEnable");
  const title = mode === "disable" ? t("security.pinDisable") : action;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !mode) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = String(fields.get("pin") ?? "");
    if (mode === "set" && (!/^[0-9]{6,8}$/.test(value) || value !== fields.get("confirmation"))) {
      setMessage(t("security.pinMismatch"));
      return;
    }
    const password = String(fields.get("password") ?? "");
    form.reset();
    setBusy(true);
    setMessage("");
    try {
      const authorization = await security.authorizeSensitiveOperation("pinChange", {
        method: "password", password,
      });
      if (!mounted.current) return;
      const next = await pin.configure(authorization, mode === "set"
        ? { action: "set", pin: value } : { action: "disable" });
      if (!mounted.current) return;
      setStatus(next);
      setMode(null);
      notify(t(mode === "set" ? "security.pinSaved" : "security.pinRemoved"));
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : String(reason);
      setMessage(t(code === "workspace_vault_invalid_password" ? "security.invalidPassword"
        : code === "workspace_vault_password_rate_limited" ? "security.passwordRateLimited"
        : "security.pinChangeFailed"));
    } finally {
      setBusy(false);
    }
  }

  function open(next: "set" | "disable" | null) {
    setMessage("");
    setMode(next);
  }

  return (
    <div className="setting-row data-setting-row" data-testid="pin-settings">
      <div className="setting-label">
        <Hash aria-hidden="true" size={18} />
        <div className="setting-label-copy">
          <span>{t("security.pinTitle")}</span>
          <small>{t(status === "blocked" ? "security.pinBlocked" : status === "unavailable"
            ? "security.pinUnavailable" : configured ? "security.pinEnabled" : "security.pinDescription")}</small>
        </div>
      </div>
      <div className="security-settings-actions">
        <button type="button" className="secondary-button" disabled={busy}
          data-testid="pin-set" onClick={() => open("set")}>{action}</button>
        {configured && <button type="button" className="secondary-button" disabled={busy}
          data-testid="pin-disable" onClick={() => open("disable")}>{t("security.pinDisable")}</button>}
      </div>
      {mode && (
        <div className="modal-backdrop" role="presentation">
          <section className="confirmation-dialog security-dialog" aria-modal="true"
            role="dialog" aria-labelledby="pin-dialog-title"
            onKeyDown={(event) => { if (!busy && event.key === "Escape") open(null); }}>
            <h2 id="pin-dialog-title">{title}</h2>
            <p>{t(mode === "disable" ? "security.pinDisableDescription" : "security.pinRules")}</p>
            <form className="security-dialog-form" onSubmit={(event) => void submit(event)}>
              <label htmlFor="pin-password">{t("security.currentPassword")}</label>
              <input id="pin-password" name="password" type="password" autoComplete="current-password"
                autoFocus required disabled={busy} />
              {mode === "set" && <>
                <label htmlFor="new-pin">{t("security.pinNew")}</label>
                <input {...pinInput} id="new-pin" name="pin" disabled={busy} />
                <label htmlFor="confirm-pin">{t("security.pinConfirm")}</label>
                <input {...pinInput} id="confirm-pin" name="confirmation" disabled={busy} />
              </>}
              {message && <p className="security-error" role="alert">{message}</p>}
              <div className="confirmation-dialog-actions">
                <button type="button" className="secondary-button" disabled={busy}
                  onClick={() => open(null)}>{t("actions.cancel")}</button>
                <button type="submit" className="primary-button" disabled={busy}>{title}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
