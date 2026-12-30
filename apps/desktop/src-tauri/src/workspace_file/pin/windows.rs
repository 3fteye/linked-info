use super::{Credentials, UNAVAILABLE, WorkspaceFileStore};
use std::fs::{File, OpenOptions};
use std::os::windows::fs::OpenOptionsExt;
use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError},
    Security::Credentials::{
        CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW,
        CredDeleteW, CredFree, CredReadW, CredWriteW,
    },
    Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE,
};

pub(super) struct LocalCredential {
    target: Vec<u16>,
    _exclusive: File,
}

impl LocalCredential {
    pub(super) fn open(store: &WorkspaceFileStore, slot: &str) -> Result<Self, String> {
        // Serialize read/reserve/verify across simultaneous console and RDP
        // processes, including when the single-instance plugin is session-local.
        let exclusive = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(store.base_directory.join(".workspace-pin.v1.lock"))
            .map_err(|_| UNAVAILABLE.to_owned())?;
        let target = format!("com.linkedinfo.desktop.pin.v1/{slot}\0")
            .encode_utf16()
            .collect();
        Ok(Self {
            target,
            _exclusive: exclusive,
        })
    }
}

impl Credentials for LocalCredential {
    fn read(&self) -> Result<Option<Vec<u8>>, String> {
        let mut raw = std::ptr::null_mut();
        // SAFETY: target is NUL-terminated. CredReadW returns one allocation
        // covering the credential and blob; copy the bounded blob before freeing.
        unsafe {
            if CredReadW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(UNAVAILABLE.to_owned())
                };
            }
            let entry = &*raw;
            let result = if entry.Persist != CRED_PERSIST_LOCAL_MACHINE
                || entry.CredentialBlob.is_null()
                || !(1..=CRED_MAX_CREDENTIAL_BLOB_SIZE).contains(&entry.CredentialBlobSize)
            {
                Err(UNAVAILABLE.to_owned())
            } else {
                let bytes = std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                );
                Ok(Some(bytes.to_vec()))
            };
            CredFree(raw.cast());
            result
        }
    }

    fn write(&self, bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() || bytes.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            return Err(UNAVAILABLE.to_owned());
        }
        let entry = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: self.target.as_ptr().cast_mut(),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: CredWriteW borrows all buffers only for this synchronous call.
        if unsafe { CredWriteW(&entry, 0) } == 0 {
            return Err(UNAVAILABLE.to_owned());
        }
        Ok(())
    }

    fn remove(&self) -> Result<(), String> {
        // SAFETY: the target buffer remains valid for the entire call.
        unsafe {
            if CredDeleteW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
                && GetLastError() != ERROR_NOT_FOUND
            {
                return Err(UNAVAILABLE.to_owned());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn windows_pin_credential_is_exclusive_and_survives_reopening() {
    for (key, value) in [
        ("GITHUB_ACTIONS", "true"),
        ("RUNNER_ENVIRONMENT", "github-hosted"),
        ("RUNNER_OS", "Windows"),
    ] {
        assert_eq!(std::env::var(key).as_deref(), Ok(value), "CI only");
    }
    let temp = std::env::var_os("RUNNER_TEMP").expect("runner temp required");
    let slot = uuid::Uuid::new_v4().to_string();
    let path = std::path::PathBuf::from(temp).join(format!("linked-info-pin-{slot}"));
    std::fs::create_dir(&path).unwrap();
    let store = WorkspaceFileStore::new(path.clone());
    {
        let local = LocalCredential::open(&store, &slot).unwrap();
        assert!(local.read().unwrap().is_none());
        assert!(LocalCredential::open(&store, &slot).is_err());
        super::PinRecord::create(&slot, "001234", &[9; 32])
            .unwrap()
            .save(&local)
            .unwrap();
        assert!(super::verify_pin(&local, &slot, "123456", |_| Ok(())).is_err());
    }
    {
        let local = LocalCredential::open(&store, &slot).unwrap();
        let record = super::PinRecord::load(&local).unwrap().unwrap();
        assert_eq!(record.failures, 1);
        let key = super::verify_pin(&local, &slot, "001234", |_| Ok(())).unwrap();
        assert_eq!(*key, [9; 32]);
        local.remove().unwrap();
        assert!(local.read().unwrap().is_none());
    }
    std::fs::remove_dir(path).unwrap();
}
