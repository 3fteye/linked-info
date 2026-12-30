import { invoke } from "@tauri-apps/api/core";

export interface SecretClipboardStatus {
  available: boolean;
  clearAfterMs: number;
}

export interface TotpCopy {
  period: number;
  counter: number;
  ticket?: string;
}

export type CopySecret = (value: string, totp?: TotpCopy) => void | Promise<void>;
export type PrepareNextCopy = (period: number, counter: number) => Promise<string>;

export interface SecretClipboard {
  inspect(): Promise<SecretClipboardStatus>;
  prepareNextTotpCopy?: PrepareNextCopy;
  copy(text: string, totp?: TotpCopy): Promise<SecretClipboardStatus>;
}

export const tauriSecretClipboard: SecretClipboard = {
  inspect() {
    return invoke<SecretClipboardStatus>("inspect_secret_clipboard");
  },
  prepareNextTotpCopy(period, counter) {
    return invoke<string>("prepare_next_totp_copy", { period, counter });
  },
  copy(text, totp) {
    return invoke<SecretClipboardStatus>("copy_secret_to_clipboard", { text, totp: totp ?? null });
  },
};

const unavailableStatus: SecretClipboardStatus = {
  available: false,
  clearAfterMs: 0,
};

export const unavailableSecretClipboard: SecretClipboard = {
  async inspect() {
    return unavailableStatus;
  },
  async copy() {
    throw new Error("secret_clipboard_unavailable");
  },
};
