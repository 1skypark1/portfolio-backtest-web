//! Where the broker credentials and the push key live: the service user's Keychain (section 8.2, assumption S1), never a file.
//! [`MemoryKeyStore`] is for tests. [`MacKeychain`] talks to `/usr/bin/security` and passes secrets on its standard input
//! (`security -i`), never on the command line, where any process could read them.

use std::collections::HashMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyError {
    Unavailable,
    Malformed,
}

pub trait KeyStore: Send + Sync {
    fn load_toss(&self) -> Result<Option<(String, String)>, KeyError>;
    fn save_toss(&self, client_id: &str, client_secret: &str) -> Result<(), KeyError>;
    fn load_vapid(&self) -> Result<Option<Vec<u8>>, KeyError>;
    fn save_vapid(&self, private_key: &[u8]) -> Result<(), KeyError>;
}

#[derive(Default)]
pub struct MemoryKeyStore {
    toss: Mutex<Option<(String, String)>>,
    vapid: Mutex<Option<Vec<u8>>>,
}

impl KeyStore for MemoryKeyStore {
    fn load_toss(&self) -> Result<Option<(String, String)>, KeyError> {
        Ok(self.toss.lock().unwrap().clone())
    }
    fn save_toss(&self, id: &str, secret: &str) -> Result<(), KeyError> {
        *self.toss.lock().unwrap() = Some((id.to_string(), secret.to_string()));
        Ok(())
    }
    fn load_vapid(&self) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(self.vapid.lock().unwrap().clone())
    }
    fn save_vapid(&self, k: &[u8]) -> Result<(), KeyError> {
        *self.vapid.lock().unwrap() = Some(k.to_vec());
        Ok(())
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(s.get(2 * i..2 * i + 2)?, 16).ok())
        .collect()
}

/// The script `security -i` reads to store one item. Values are hex, so nothing in them needs quoting; it goes to stdin.
pub fn add_script(service: &str, account: &str, value: &[u8]) -> String {
    format!(
        "add-generic-password -U -s {service} -a {account} -w {}\n",
        hex(value)
    )
}

pub struct MacKeychain {
    service: String,
}

impl MacKeychain {
    /// `service` names this gateway's items, e.g. `pbl-gateway`.
    pub fn new(service: &str) -> MacKeychain {
        MacKeychain {
            service: service.to_string(),
        }
    }

    fn find(&self, account: &str) -> Result<Option<Vec<u8>>, KeyError> {
        let out = Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-s",
                &self.service,
                "-a",
                account,
                "-w",
            ])
            .stdin(Stdio::null())
            .output()
            .map_err(|_| KeyError::Unavailable)?;
        match out.status.code() {
            Some(0) => {
                let text = String::from_utf8(out.stdout).map_err(|_| KeyError::Malformed)?;
                Ok(Some(unhex(text.trim()).ok_or(KeyError::Malformed)?))
            }
            // 44: the item does not exist
            Some(44) => Ok(None),
            _ => Err(KeyError::Unavailable),
        }
    }

    fn add(&self, account: &str, value: &[u8]) -> Result<(), KeyError> {
        let mut child = Command::new("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| KeyError::Unavailable)?;
        let script = add_script(&self.service, account, value);
        child
            .stdin
            .take()
            .ok_or(KeyError::Unavailable)?
            .write_all(script.as_bytes())
            .map_err(|_| KeyError::Unavailable)?;
        let status = child.wait().map_err(|_| KeyError::Unavailable)?;
        if status.success() {
            Ok(())
        } else {
            Err(KeyError::Unavailable)
        }
    }
}

impl KeyStore for MacKeychain {
    fn load_toss(&self) -> Result<Option<(String, String)>, KeyError> {
        let Some(raw) = self.find("toss-credentials")? else {
            return Ok(None);
        };
        let v: HashMap<String, String> =
            serde_json::from_slice(&raw).map_err(|_| KeyError::Malformed)?;
        match (v.get("id"), v.get("secret")) {
            (Some(i), Some(s)) => Ok(Some((i.clone(), s.clone()))),
            _ => Err(KeyError::Malformed),
        }
    }

    fn save_toss(&self, id: &str, secret: &str) -> Result<(), KeyError> {
        let body = serde_json::to_vec(&serde_json::json!({"id": id, "secret": secret}))
            .map_err(|_| KeyError::Malformed)?;
        self.add("toss-credentials", &body)
    }

    fn load_vapid(&self) -> Result<Option<Vec<u8>>, KeyError> {
        self.find("vapid-private-key")
    }

    fn save_vapid(&self, k: &[u8]) -> Result<(), KeyError> {
        self.add("vapid-private-key", k)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_secret_is_in_the_script_not_in_a_command_line() {
        let s = add_script("pbl-gateway", "toss-credentials", b"hunter2");
        assert!(s.starts_with("add-generic-password -U -s pbl-gateway -a toss-credentials -w "));
        assert!(s.ends_with('\n'));
        assert!(!s.contains("hunter2"), "the value is hex-encoded");
        assert!(s.contains(&hex(b"hunter2")));
        assert_eq!(unhex(&hex(b"hunter2")).unwrap(), b"hunter2");
        assert!(unhex("zz").is_none() && unhex("abc").is_none());
    }

    #[test]
    fn the_memory_store_round_trips() {
        let m = MemoryKeyStore::default();
        assert_eq!(m.load_toss(), Ok(None));
        m.save_toss("id", "secret").unwrap();
        assert_eq!(m.load_toss().unwrap().unwrap().0, "id");
        m.save_vapid(&[7u8; 32]).unwrap();
        assert_eq!(m.load_vapid().unwrap().unwrap().len(), 32);
    }
}
