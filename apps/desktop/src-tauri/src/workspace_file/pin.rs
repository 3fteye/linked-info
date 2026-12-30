//! The vault contains only an opaque slot ID. The PIN-wrapped key and attempt
//! budget stay together in a non-roaming Windows credential, never in exports.
use super::*;

#[cfg(windows)]
mod windows;

const MAX_FAILURES: u8 = 5;
const UNAVAILABLE: &str = "workspace_pin_unavailable";
const BLOCKED: &str = "workspace_pin_blocked";
const INVALID: &str = "workspace_pin_incorrect";
const BAD_FORMAT: &str = "workspace_pin_format";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PinStatus {
    Unsupported,
    Disabled,
    Enabled,
    Blocked,
    Unavailable,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum PinChange {
    Set { pin: String },
    Disable,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PinRecord {
    version: u8,
    failures: u8,
    salt: String,
    wrapped: CipherEnvelope,
}

trait Credentials {
    fn read(&self) -> Result<Option<Vec<u8>>, String>;
    fn write(&self, bytes: &[u8]) -> Result<(), String>;
    fn remove(&self) -> Result<(), String>;
}

fn validate_pin(pin: &str) -> Result<(), String> {
    if !(6..=8).contains(&pin.len()) || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(BAD_FORMAT.to_owned());
    }
    Ok(())
}

fn pin_key(pin: &str, salt: &str) -> Result<Zeroizing<[u8; DATA_KEY_BYTES]>, String> {
    validate_pin(pin)?;
    let params = KdfEnvelope {
        algorithm: "argon2id".to_owned(),
        memory_kib: ARGON2_MEMORY_KIB,
        iterations: ARGON2_ITERATIONS,
        parallelism: ARGON2_PARALLELISM,
        salt: salt.to_owned(),
    };
    derive_password_key(pin, &params)
}

fn pin_aad(slot: &str) -> String {
    format!("linked-info/workspace-pin/v1/{slot}")
}

impl PinRecord {
    fn create(slot: &str, pin: &str, key: &[u8; DATA_KEY_BYTES]) -> Result<Self, String> {
        let salt = encode_bytes(&random_array::<SALT_BYTES>()?);
        let wrapping_key = pin_key(pin, &salt)?;
        Ok(Self {
            version: 1,
            failures: 0,
            salt,
            wrapped: encrypt_bytes(key, &wrapping_key, pin_aad(slot).as_bytes())?,
        })
    }

    fn load(credentials: &impl Credentials) -> Result<Option<Self>, String> {
        let Some(bytes) = credentials.read()? else {
            return Ok(None);
        };
        let record: Self = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE.to_owned())?;
        if record.version != 1
            || record.failures > MAX_FAILURES
            || decode_fixed::<SALT_BYTES>(&record.salt, "salt").is_err()
            || record.wrapped.algorithm != "xchacha20poly1305"
            || decode_fixed::<NONCE_BYTES>(&record.wrapped.nonce, "nonce").is_err()
            || decode_fixed::<{ DATA_KEY_BYTES + 16 }>(&record.wrapped.ciphertext, "key").is_err()
        {
            return Err(UNAVAILABLE.to_owned());
        }
        Ok(Some(record))
    }

    fn save(&self, credentials: &impl Credentials) -> Result<(), String> {
        credentials.write(&serde_json::to_vec(self).map_err(|_| UNAVAILABLE.to_owned())?)
    }

    fn status(&self) -> PinStatus {
        if self.failures >= MAX_FAILURES {
            PinStatus::Blocked
        } else {
            PinStatus::Enabled
        }
    }
}

fn reset_failures(credentials: &impl Credentials) -> Result<(), String> {
    if let Some(mut record) = PinRecord::load(credentials)?
        && record.failures != 0
    {
        record.failures = 0;
        record.save(credentials)?;
    }
    Ok(())
}

fn verify_pin(
    credentials: &impl Credentials,
    slot: &str,
    pin: &str,
    verify: impl FnOnce(&[u8; DATA_KEY_BYTES]) -> Result<(), String>,
) -> Result<Zeroizing<[u8; DATA_KEY_BYTES]>, String> {
    validate_pin(pin)?;
    let mut record = PinRecord::load(credentials)?.ok_or_else(|| UNAVAILABLE.to_owned())?;
    if record.status() == PinStatus::Blocked {
        return Err(BLOCKED.to_owned());
    }
    // Reserve before checking the secret. A write failure or process exit must
    // never permit an uncounted attempt.
    record.failures += 1;
    record.save(credentials)?;
    let wrapping_key = pin_key(pin, &record.salt)?;
    let bytes = Zeroizing::new(
        decrypt_bytes(&record.wrapped, &wrapping_key, pin_aad(slot).as_bytes()).map_err(|_| {
            if record.status() == PinStatus::Blocked {
                BLOCKED.to_owned()
            } else {
                INVALID.to_owned()
            }
        })?,
    );
    let key = Zeroizing::new(
        bytes
            .as_slice()
            .try_into()
            .map_err(|_| UNAVAILABLE.to_owned())?,
    );
    verify(&key)?;
    record.failures = 0;
    record.save(credentials)?;
    Ok(key)
}

#[cfg(windows)]
use self::windows::LocalCredential;

#[cfg(not(windows))]
struct LocalCredential;

#[cfg(not(windows))]
impl LocalCredential {
    fn open(_: &WorkspaceFileStore, _: &str) -> Result<Self, String> {
        Err(UNAVAILABLE.to_owned())
    }
}

#[cfg(not(windows))]
impl Credentials for LocalCredential {
    fn read(&self) -> Result<Option<Vec<u8>>, String> {
        Err(UNAVAILABLE.to_owned())
    }
    fn write(&self, _: &[u8]) -> Result<(), String> {
        Err(UNAVAILABLE.to_owned())
    }
    fn remove(&self) -> Result<(), String> {
        Err(UNAVAILABLE.to_owned())
    }
}

pub(super) fn after_password_unlock(store: &WorkspaceFileStore, metadata: &VaultMetadata) {
    if let Some(slot) = metadata.pin_slot.as_deref()
        && let Ok(credentials) = LocalCredential::open(store, slot)
    {
        // A missing or inaccessible convenience credential must never block
        // primary authentication. An unconfirmed reset leaves PIN locked out.
        let _ = reset_failures(&credentials);
    }
}

pub(super) fn remove_local(
    store: &WorkspaceFileStore,
    metadata: &VaultMetadata,
) -> Result<(), String> {
    if cfg!(windows)
        && let Some(slot) = metadata.pin_slot.as_deref()
    {
        LocalCredential::open(store, slot)?.remove()?;
    }
    Ok(())
}

fn inspect(store: &WorkspaceFileStore) -> Result<PinStatus, String> {
    if !cfg!(windows) {
        return Ok(PinStatus::Unsupported);
    }
    let Some(slot) = store.read_vault_metadata()?.and_then(|m| m.pin_slot) else {
        return Ok(PinStatus::Disabled);
    };
    let credentials = LocalCredential::open(store, &slot)?;
    Ok(PinRecord::load(&credentials)?.map_or(PinStatus::Disabled, |r| r.status()))
}

#[tauri::command]
pub async fn inspect_workspace_pin(
    app: AppHandle,
    state: tauri::State<'_, WorkspaceVaultState>,
) -> Result<PinStatus, String> {
    let store = workspace_store(&app).map_err(|_| UNAVAILABLE.to_owned())?;
    let lock = state.operation_lock();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().map_err(|_| UNAVAILABLE.to_owned())?;
        Ok(inspect(&store).unwrap_or(PinStatus::Unavailable))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

#[tauri::command]
pub async fn configure_workspace_pin(
    app: AppHandle,
    state: tauri::State<'_, WorkspaceVaultState>,
    authorization: String,
    change: PinChange,
) -> Result<PinStatus, String> {
    let permit =
        state.consume_sensitive_authorization(SensitiveOperation::PinChange, &authorization)?;
    let store = workspace_store(&app).map_err(|_| UNAVAILABLE.to_owned())?;
    let lock = state.operation_lock();
    let new_pin = match change {
        PinChange::Set { pin } => Some(Zeroizing::new(pin)),
        PinChange::Disable => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().map_err(|_| UNAVAILABLE.to_owned())?;
        let vault = app.state::<WorkspaceVaultState>();
        vault.ensure_access_permit(permit)?;
        recover_pending_migration(&store)?;
        let mut metadata = store
            .read_vault_metadata()?
            .ok_or_else(|| "workspace_vault_not_configured".to_owned())?;
        let slot = metadata
            .pin_slot
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let credentials = LocalCredential::open(&store, &slot)?;
        if let Some(pin) = new_pin {
            let data_key = vault.data_key()?;
            let record = PinRecord::create(&slot, &pin, &data_key)?;
            vault.ensure_access_permit(permit)?;
            // Allocate an inert slot first. The single credential write below
            // is the activation point for both setup and replacement.
            if metadata.pin_slot.is_none() {
                metadata.pin_slot = Some(slot);
                let bytes = serde_json::to_vec(&metadata).map_err(|_| UNAVAILABLE.to_owned())?;
                if write_vault_metadata_commit_aware(&store, &bytes)?
                    != AtomicWriteStatus::Committed
                {
                    return Err(UNAVAILABLE.to_owned());
                }
            }
            vault.ensure_access_permit(permit)?;
            record.save(&credentials)?;
            Ok(PinStatus::Enabled)
        } else {
            vault.ensure_access_permit(permit)?;
            credentials.remove()?;
            Ok(PinStatus::Disabled)
        }
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

#[tauri::command]
pub async fn unlock_workspace_with_pin(
    app: AppHandle,
    state: tauri::State<'_, WorkspaceVaultState>,
    system_unlock_state: tauri::State<'_, SystemUnlockState>,
    pin: String,
) -> Result<WorkspaceSecurityStatus, String> {
    let pin = Zeroizing::new(pin);
    validate_pin(&pin)?;
    let expected = state.begin_unlock_generation()?;
    if state.is_unlocked()? {
        return Err("workspace_vault_session_expired".to_owned());
    }
    let store = workspace_store(&app).map_err(|_| UNAVAILABLE.to_owned())?;
    let provider = system_unlock_state.provider();
    let lock = state.operation_lock();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().map_err(|_| UNAVAILABLE.to_owned())?;
        let state = app.state::<WorkspaceVaultState>();
        // An unlock attempt carries only a generation, never an access permit.
        let check = || {
            if state.begin_unlock_generation()? != expected {
                return Err("workspace_vault_session_expired".to_owned());
            }
            Ok(())
        };
        check()?;
        recover_pending_workspace_transactions(&store, provider.as_ref())?;
        let metadata = store
            .read_vault_metadata()?
            .ok_or_else(|| UNAVAILABLE.to_owned())?;
        let slot = metadata
            .pin_slot
            .as_deref()
            .ok_or_else(|| UNAVAILABLE.to_owned())?;
        let credentials = LocalCredential::open(&store, slot)?;
        let key = verify_pin(&credentials, slot, &pin, |key| {
            verify_encrypted_store(&store, &metadata, key)?;
            check()
        })?;
        state.replace_data_key_at_generation(*key, Some(expected))?;
        state.set_idle_timeout(metadata.idle_timeout_minutes);
        crate::capsule::revoke(&app);
        Ok(WorkspaceSecurityStatus {
            encrypted: true,
            locked: false,
            system_unlock_available: provider.available(),
            system_unlock_enabled: system_unlock_enabled(Some(&metadata), provider.as_ref()),
            idle_timeout_minutes: metadata.idle_timeout_minutes,
        })
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[derive(Default)]
    struct TestCredential {
        bytes: RefCell<Option<Vec<u8>>>,
        deny_writes: Cell<bool>,
    }

    impl Credentials for TestCredential {
        fn read(&self) -> Result<Option<Vec<u8>>, String> {
            Ok(self.bytes.borrow().clone())
        }

        fn write(&self, bytes: &[u8]) -> Result<(), String> {
            if self.deny_writes.get() {
                return Err(UNAVAILABLE.to_owned());
            }
            self.bytes.replace(Some(bytes.to_vec()));
            Ok(())
        }

        fn remove(&self) -> Result<(), String> {
            self.bytes.take();
            Ok(())
        }
    }

    const SLOT: &str = "a007895d-bdc1-4d0d-825f-2ffd24620933";
    const KEY: [u8; DATA_KEY_BYTES] = [7; DATA_KEY_BYTES];
    const PIN: &str = "001234";

    fn enrolled() -> TestCredential {
        let credential = TestCredential::default();
        PinRecord::create(SLOT, PIN, &KEY)
            .unwrap()
            .save(&credential)
            .unwrap();
        credential
    }

    #[test]
    fn accepts_only_six_to_eight_ascii_digits_and_preserves_leading_zeroes() {
        for value in [
            "",
            "12345",
            "123456789",
            " 123456",
            "１２３４５６",
            "12a456",
        ] {
            assert_eq!(validate_pin(value).unwrap_err(), BAD_FORMAT);
        }
        for value in [PIN, "0012345", "00123456"] {
            validate_pin(value).unwrap();
        }
        let credential = enrolled();
        let key = verify_pin(&credential, SLOT, PIN, |_| Ok(())).unwrap();
        assert_eq!(*key, KEY);
        assert_eq!(
            verify_pin(&credential, SLOT, "123400", |_| Ok(())).unwrap_err(),
            INVALID
        );
    }

    #[test]
    fn lockout_survives_restart_and_only_the_primary_path_resets_it() {
        let first = enrolled();
        for _ in 1..MAX_FAILURES {
            assert_eq!(
                verify_pin(&first, SLOT, "888888", |_| Ok(())).unwrap_err(),
                INVALID
            );
        }
        let next = TestCredential::default();
        next.write(&first.read().unwrap().unwrap()).unwrap();
        assert_eq!(
            verify_pin(&next, SLOT, "888888", |_| Ok(())).unwrap_err(),
            BLOCKED
        );
        assert_eq!(
            verify_pin(&next, SLOT, PIN, |_| Ok(())).unwrap_err(),
            BLOCKED
        );
        reset_failures(&next).unwrap();
        assert_eq!(*verify_pin(&next, SLOT, PIN, |_| Ok(())).unwrap(), KEY);
    }

    #[test]
    fn refuses_uncounted_attempts_and_verifies_storage_before_resetting() {
        let credential = enrolled();
        credential.deny_writes.set(true);
        assert_eq!(
            verify_pin(&credential, SLOT, PIN, |_| panic!("unreserved attempt")).unwrap_err(),
            UNAVAILABLE
        );
        credential.deny_writes.set(false);
        assert_eq!(
            verify_pin(&credential, SLOT, PIN, |_| Err("invalid_store".to_owned())).unwrap_err(),
            "invalid_store"
        );
        assert_eq!(PinRecord::load(&credential).unwrap().unwrap().failures, 1);
        verify_pin(&credential, SLOT, PIN, |_| Ok(())).unwrap();
        assert_eq!(PinRecord::load(&credential).unwrap().unwrap().failures, 0);
    }

    #[test]
    fn slot_account_replacement_and_deletion_are_independent_of_master_access() {
        let credential = enrolled();
        let another_account = TestCredential::default();
        assert!(verify_pin(&another_account, SLOT, PIN, |_| Ok(())).is_err());
        assert!(verify_pin(&credential, "different-slot", PIN, |_| Ok(())).is_err());
        PinRecord::create(SLOT, "12345678", &KEY)
            .unwrap()
            .save(&credential)
            .unwrap();
        assert!(verify_pin(&credential, SLOT, PIN, |_| Ok(())).is_err());
        assert_eq!(
            *verify_pin(&credential, SLOT, "12345678", |_| Ok(())).unwrap(),
            KEY
        );
        credential.remove().unwrap();
        assert!(verify_pin(&credential, SLOT, "12345678", |_| Ok(())).is_err());
    }

    #[test]
    fn malformed_credentials_and_unknown_versions_fail_closed() {
        let credential = enrolled();
        let mut record = PinRecord::load(&credential).unwrap().unwrap();
        record.version = 2;
        record.save(&credential).unwrap();
        assert!(PinRecord::load(&credential).is_err());
        record.version = 1;
        record.failures = MAX_FAILURES + 1;
        record.save(&credential).unwrap();
        assert!(PinRecord::load(&credential).is_err());
        credential.write(b"{}").unwrap();
        assert!(reset_failures(&credential).is_err());
    }

    #[test]
    fn local_slot_is_optional_preserved_on_rewrap_and_excluded_from_export() {
        let mut vault = create_vault_metadata("strong test password", &KEY, vec![]).unwrap();
        let old = serde_json::to_string(&vault).unwrap();
        assert!(!old.contains("pinSlot"));
        assert!(parse_vault_metadata(&old).unwrap().pin_slot.is_none());
        vault.pin_slot = Some("invalid".into());
        assert!(parse_vault_metadata(&serde_json::to_string(&vault).unwrap()).is_err());
        vault.pin_slot = Some(SLOT.into());
        let changed = rewrap_vault_metadata(vault, "another test password", &KEY).unwrap();
        assert_eq!(changed.pin_slot.as_deref(), Some(SLOT));
        assert_eq!(
            unwrap_data_key(&changed, "another test password").unwrap(),
            KEY
        );
        let exported = encrypt_export("synthetic", &changed, &KEY).unwrap();
        assert!(!exported.contains(SLOT));
        assert!(!exported.contains("pinSlot"));
    }

    #[test]
    fn session_lock_during_pin_verification_cannot_publish_the_key() {
        let state = WorkspaceVaultState::default();
        let generation = state.begin_unlock_generation().unwrap();
        let key = verify_pin(&enrolled(), SLOT, PIN, |_| {
            state.revoke_access()?;
            Ok(())
        })
        .unwrap();
        let result = state.replace_data_key_at_generation(*key, Some(generation));
        assert_eq!(result.unwrap_err(), "workspace_vault_session_expired");
        assert!(!state.is_unlocked().unwrap());
    }

    #[test]
    fn pin_change_grant_is_single_use_and_cannot_authorize_export() {
        let state = WorkspaceVaultState::default();
        let permit = state.issue_test_access_permit();
        let grant = || {
            state
                .issue_sensitive_authorization(SensitiveOperation::PinChange, permit)
                .unwrap()
        };
        assert!(
            state
                .consume_sensitive_authorization(SensitiveOperation::ExportWorkspace, &grant())
                .is_err()
        );
        let token = grant();
        state
            .consume_sensitive_authorization(SensitiveOperation::PinChange, &token)
            .unwrap();
        assert!(
            state
                .consume_sensitive_authorization(SensitiveOperation::PinChange, &token)
                .is_err()
        );
    }
}
