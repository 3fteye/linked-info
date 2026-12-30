use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

use crate::workspace_file::{
    WorkspaceVaultState, begin_workspace_access, ensure_access_generation, ensure_workspace_access,
};

const SECRET_CLIPBOARD_CLEAR_AFTER_MILLISECONDS: u64 = 45_000;
const MAXIMUM_SECRET_CLIPBOARD_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretClipboardStatus {
    available: bool,
    clear_after_ms: u64,
}

const CODE_CHANGED: &str = "totp_code_changed";
const COPY_SUPERSEDED: &str = "totp_copy_superseded";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TotpCopy {
    period: u64,
    counter: u64,
    ticket: Option<String>,
}

impl TotpCopy {
    fn remaining_at(&self, now_ms: u64) -> Result<Duration, String> {
        if !(1..=300).contains(&self.period) {
            return Err(CODE_CHANGED.to_owned());
        }
        let period_ms = self.period * 1_000;
        if now_ms / period_ms != self.counter {
            return Err(CODE_CHANGED.to_owned());
        }
        let remaining = period_ms - now_ms % period_ms;
        Ok(Duration::from_millis(
            remaining.min(SECRET_CLIPBOARD_CLEAR_AFTER_MILLISECONDS),
        ))
    }

    fn remaining(&self) -> Result<Duration, String> {
        self.remaining_at(now_ms()?)
    }
}

fn now_ms() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .map_err(|_| CODE_CHANGED.to_owned())
}

// The webview receives an opaque one-use ticket, never clipboard data or the
// system-wide sequence number. No future code is generated or held here.
struct PendingCopy {
    ticket: String,
    sequence: u32,
    generation: u64,
    period: u64,
    counter: u64,
}

impl PendingCopy {
    fn note_own_clear(&mut self, previous: u32, cleared: u32) {
        if self.sequence == previous {
            self.sequence = cleared;
        }
    }

    fn matches(&self, copy: &TotpCopy, generation: u64, sequence: u32) -> bool {
        self.generation == generation
            && self.sequence == sequence
            && self.period == copy.period
            && self.counter == copy.counter
            && copy.ticket.as_deref() == Some(self.ticket.as_str())
    }
}

#[derive(Clone, Default)]
pub struct SecretClipboardState {
    pending_copy: Arc<Mutex<Option<PendingCopy>>>,
    active_sequence: Arc<Mutex<Option<u32>>>,
    operation_lock: Arc<Mutex<()>>,
}

impl SecretClipboardState {
    fn sequence_handle(&self) -> Arc<Mutex<Option<u32>>> {
        Arc::clone(&self.active_sequence)
    }

    fn operation_lock(&self) -> Arc<Mutex<()>> {
        Arc::clone(&self.operation_lock)
    }
}

#[tauri::command]
pub fn inspect_secret_clipboard() -> SecretClipboardStatus {
    SecretClipboardStatus {
        available: platform::available(),
        clear_after_ms: SECRET_CLIPBOARD_CLEAR_AFTER_MILLISECONDS,
    }
}

#[tauri::command]
pub fn prepare_next_totp_copy(
    app: AppHandle,
    vault_state: tauri::State<'_, WorkspaceVaultState>,
    clipboard_state: tauri::State<'_, SecretClipboardState>,
    period: u64,
    counter: u64,
) -> Result<String, String> {
    let permit = begin_workspace_access(&app, &vault_state)?
        .ok_or_else(|| "secret_clipboard_requires_encryption".to_owned())?;
    if !(1..=300).contains(&period) || now_ms()? / (period * 1_000) + 1 != counter {
        return Err(CODE_CHANGED.to_owned());
    }
    let ticket = uuid::Uuid::new_v4().to_string();
    let mut pending = clipboard_state
        .pending_copy
        .lock()
        .map_err(|_| "secret_clipboard_state_unavailable".to_owned())?;
    *pending = Some(PendingCopy {
        ticket: ticket.clone(),
        sequence: platform::current_sequence()?,
        generation: permit.generation(),
        period,
        counter,
    });
    Ok(ticket)
}

#[tauri::command]
pub async fn copy_secret_to_clipboard(
    app: AppHandle,
    vault_state: tauri::State<'_, WorkspaceVaultState>,
    clipboard_state: tauri::State<'_, SecretClipboardState>,
    text: String,
    totp: Option<TotpCopy>,
) -> Result<SecretClipboardStatus, String> {
    validate_secret_text(&text)?;
    if !platform::available() {
        return Err("secret_clipboard_unavailable".to_owned());
    }
    let permit = begin_workspace_access(&app, &vault_state)?
        .ok_or_else(|| "secret_clipboard_requires_encryption".to_owned())?;
    let access_generation = vault_state.access_generation();
    let active_sequence = clipboard_state.sequence_handle();
    let operation_lock = clipboard_state.operation_lock();
    let pending_copy = Arc::clone(&clipboard_state.pending_copy);
    if let Some(code) = &totp {
        code.remaining()?;
    }
    let text = Zeroizing::new(text);
    let (sequence, totp) = tauri::async_runtime::spawn_blocking(move || {
        let _guard = operation_lock
            .lock()
            .map_err(|_| "secret_clipboard_state_unavailable".to_owned())?;
        ensure_access_generation(&access_generation, Some(permit))?;
        let sequence = platform::write_text(&text, || {
            // OpenClipboard may retry. Check the live period and sequence
            // while holding the clipboard, before discarding any existing data.
            ensure_access_generation(&access_generation, Some(permit))?;
            let mut pending = pending_copy
                .lock()
                .map_err(|_| "secret_clipboard_state_unavailable".to_owned())?;
            if let Some(code) = &totp {
                code.remaining()?;
                if code.ticket.is_some() {
                    let sequence = platform::current_sequence()?;
                    if !pending
                        .as_ref()
                        .is_some_and(|request| request.matches(code, permit.generation(), sequence))
                    {
                        return Err(COPY_SUPERSEDED.to_owned());
                    }
                }
            }
            *pending = None;
            Ok(())
        })?;
        let set_result = active_sequence
            .lock()
            .map_err(|_| "secret_clipboard_state_unavailable".to_owned())
            .map(|mut active| *active = Some(sequence));
        if let Err(error) = set_result {
            let _ = platform::clear_if_unchanged(sequence);
            return Err(error);
        }
        Ok((sequence, totp))
    })
    .await
    .map_err(|error| error.to_string())??;

    if let Err(error) = ensure_workspace_access(&app, &vault_state, Some(permit)) {
        let clear_result =
            tauri::async_runtime::spawn_blocking(move || platform::clear_if_unchanged(sequence))
                .await;
        let active_sequence = clipboard_state.sequence_handle();
        if matches!(clear_result, Ok(Ok(_))) {
            forget_sequence(&active_sequence, sequence);
        } else {
            schedule_clear_after(&clipboard_state, sequence, Duration::ZERO);
        }
        return Err(error);
    }

    let delay = match totp {
        Some(code) => match code.remaining() {
            Ok(remaining) => remaining,
            Err(error) => {
                schedule_clear_after(&clipboard_state, sequence, Duration::ZERO);
                return Err(error);
            }
        },
        None => Duration::from_millis(SECRET_CLIPBOARD_CLEAR_AFTER_MILLISECONDS),
    };
    schedule_clear_after(&clipboard_state, sequence, delay);
    Ok(SecretClipboardStatus {
        available: true,
        clear_after_ms: delay.as_millis() as u64,
    })
}

pub fn clear_active(app: &AppHandle) {
    let state = app.state::<SecretClipboardState>();
    if let Ok(mut pending) = state.pending_copy.lock() {
        *pending = None;
    }
    let Ok(active) = state.active_sequence.lock() else {
        return;
    };
    let Some(sequence) = *active else {
        return;
    };
    drop(active);
    if platform::clear_if_unchanged(sequence).is_ok()
        && let Ok(mut active) = state.active_sequence.lock()
        && *active == Some(sequence)
    {
        *active = None;
    }
}

fn validate_secret_text(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Err("secret_clipboard_empty".to_owned());
    }
    if text.len() > MAXIMUM_SECRET_CLIPBOARD_BYTES {
        return Err("secret_clipboard_too_large".to_owned());
    }
    if text.contains('\0') {
        return Err("secret_clipboard_contains_null".to_owned());
    }
    Ok(())
}

fn schedule_clear_after(state: &SecretClipboardState, sequence: u32, delay: Duration) {
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        let active_sequence = state.sequence_handle();
        tokio::time::sleep(delay).await;
        for attempt in 0..5 {
            let is_active = active_sequence
                .lock()
                .map(|active| *active == Some(sequence))
                .unwrap_or(false);
            if !is_active {
                return;
            }
            let worker = state.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                let _guard = worker
                    .operation_lock
                    .lock()
                    .map_err(|_| "secret_clipboard_state_unavailable".to_owned())?;
                // Our own expiry may run immediately before the next code is
                // ready. Follow only the sequence observed inside that clear.
                if let Some(cleared) = platform::clear_if_unchanged(sequence)?
                    && let Ok(mut pending) = worker.pending_copy.lock()
                    && let Some(request) = pending.as_mut()
                {
                    request.note_own_clear(sequence, cleared);
                }
                Ok::<(), String>(())
            })
            .await;
            match result {
                Ok(Ok(_)) => break,
                _ if attempt < 4 => tokio::time::sleep(Duration::from_secs(1)).await,
                _ => return,
            }
        }
        forget_sequence(&active_sequence, sequence);
    });
}

fn forget_sequence(active_sequence: &Mutex<Option<u32>>, sequence: u32) {
    if let Ok(mut active) = active_sequence.lock()
        && *active == Some(sequence)
    {
        *active = None;
    }
}

#[cfg(windows)]
mod platform {
    use std::ptr::null_mut;
    use std::thread;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{GlobalFree, HGLOBAL};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardSequenceNumber, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use zeroize::Zeroizing;

    const CF_UNICODETEXT: u32 = 13;

    struct ClipboardGuard;

    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    struct OwnedGlobalMemory(HGLOBAL);

    impl OwnedGlobalMemory {
        fn release(&mut self) {
            self.0 = null_mut();
        }
    }

    impl Drop for OwnedGlobalMemory {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    GlobalFree(self.0);
                }
            }
        }
    }

    pub fn available() -> bool {
        true
    }

    pub fn current_sequence() -> Result<u32, String> {
        let sequence = unsafe { GetClipboardSequenceNumber() };
        if sequence == 0 {
            return Err("secret_clipboard_sequence_unavailable".to_owned());
        }
        Ok(sequence)
    }

    pub fn write_text(
        text: &str,
        before_write: impl FnOnce() -> Result<(), String>,
    ) -> Result<u32, String> {
        let utf16 = Zeroizing::new(
            text.encode_utf16()
                .chain(std::iter::once(0))
                .collect::<Vec<_>>(),
        );
        let byte_count = utf16
            .len()
            .checked_mul(std::mem::size_of::<u16>())
            .ok_or_else(|| "secret_clipboard_too_large".to_owned())?;
        let mut memory = OwnedGlobalMemory(unsafe { GlobalAlloc(GMEM_MOVEABLE, byte_count) });
        if memory.0.is_null() {
            return Err("secret_clipboard_allocation_failed".to_owned());
        }
        let destination = unsafe { GlobalLock(memory.0) }.cast::<u16>();
        if destination.is_null() {
            return Err("secret_clipboard_allocation_failed".to_owned());
        }
        unsafe {
            std::ptr::copy_nonoverlapping(utf16.as_ptr(), destination, utf16.len());
            GlobalUnlock(memory.0);
        }

        let _clipboard = open_clipboard()?;
        before_write()?;
        if unsafe { EmptyClipboard() } == 0 {
            return Err("secret_clipboard_write_failed".to_owned());
        }
        if unsafe { SetClipboardData(CF_UNICODETEXT, memory.0) }.is_null() {
            return Err("secret_clipboard_write_failed".to_owned());
        }
        memory.release();
        current_sequence()
    }

    pub fn clear_if_unchanged(expected_sequence: u32) -> Result<Option<u32>, String> {
        if unsafe { GetClipboardSequenceNumber() } != expected_sequence {
            return Ok(None);
        }
        let _clipboard = open_clipboard()?;
        if unsafe { GetClipboardSequenceNumber() } != expected_sequence {
            return Ok(None);
        }
        if unsafe { EmptyClipboard() } == 0 {
            return Err("secret_clipboard_clear_failed".to_owned());
        }
        current_sequence().map(Some)
    }

    fn open_clipboard() -> Result<ClipboardGuard, String> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(null_mut()) } != 0 {
                return Ok(ClipboardGuard);
            }
            thread::sleep(Duration::from_millis(25));
        }
        Err("secret_clipboard_busy".to_owned())
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn available() -> bool {
        false
    }

    pub fn current_sequence() -> Result<u32, String> {
        Err("secret_clipboard_unavailable".to_owned())
    }

    pub fn write_text(
        _text: &str,
        _before_write: impl FnOnce() -> Result<(), String>,
    ) -> Result<u32, String> {
        Err("secret_clipboard_unavailable".to_owned())
    }

    pub fn clear_if_unchanged(_expected_sequence: u32) -> Result<Option<u32>, String> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn totp_validity_is_checked_at_write_time_with_a_shorter_cleanup_deadline() {
        let mut copy = TotpCopy {
            period: 30,
            counter: 1,
            ticket: None,
        };
        assert_eq!(copy.remaining_at(29_999).unwrap_err(), CODE_CHANGED);
        assert_eq!(copy.remaining_at(30_000).unwrap(), Duration::from_secs(30));
        assert_eq!(copy.remaining_at(59_999).unwrap(), Duration::from_millis(1));
        assert_eq!(copy.remaining_at(60_000).unwrap_err(), CODE_CHANGED);
        copy.period = 300;
        assert_eq!(copy.remaining_at(300_000).unwrap(), Duration::from_secs(45));
        copy.period = 0;
        assert!(copy.remaining_at(0).is_err());
        copy.period = 301;
        assert!(copy.remaining_at(301_000).is_err());
    }

    #[test]
    fn queued_copy_requires_an_unchanged_clipboard_session_and_period() {
        let request = PendingCopy {
            ticket: "test-ticket".to_owned(),
            sequence: 7,
            generation: 8,
            period: 30,
            counter: 2,
        };
        let mut copy = TotpCopy {
            period: 30,
            counter: 2,
            ticket: Some(request.ticket.clone()),
        };
        assert!(request.matches(&copy, 8, 7));
        assert!(!request.matches(&copy, 8, 9));
        assert!(!request.matches(&copy, 9, 7));
        copy.counter = 3;
        assert!(!request.matches(&copy, 8, 7));
        copy.counter = 2;
        copy.ticket = Some("other-ticket".to_owned());
        assert!(!request.matches(&copy, 8, 7));
    }

    #[test]
    fn cleanup_only_advances_the_ticket_for_the_content_we_cleared() {
        let mut pending = PendingCopy {
            ticket: "test-ticket".to_owned(),
            sequence: 12,
            generation: 4,
            period: 30,
            counter: 2,
        };
        pending.note_own_clear(10, 11);
        assert_eq!(pending.sequence, 12);
        pending.note_own_clear(12, 13);
        assert_eq!(pending.sequence, 13);
    }

    #[test]
    fn secret_clipboard_rejects_empty_oversized_and_null_text() {
        assert_eq!(
            validate_secret_text("").unwrap_err(),
            "secret_clipboard_empty"
        );
        assert_eq!(
            validate_secret_text(&"x".repeat(MAXIMUM_SECRET_CLIPBOARD_BYTES + 1)).unwrap_err(),
            "secret_clipboard_too_large"
        );
        assert_eq!(
            validate_secret_text("prefix\0suffix").unwrap_err(),
            "secret_clipboard_contains_null"
        );
        assert!(validate_secret_text("JBSWY3DPEHPK3PXP").is_ok());
    }
}
