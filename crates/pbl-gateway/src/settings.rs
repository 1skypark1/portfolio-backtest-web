//! The gateway's settings file and the start-refusal checks of section 8.2.

use pbl_account::code::Code;
use pbl_account::config::Config;
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

fn d_bind() -> String {
    "127.0.0.1:8787".to_string()
}
fn d_session_days() -> u32 {
    7
}
fn d_interval() -> u32 {
    30
}
fn d_first() -> u32 {
    10
}
fn d_post() -> u32 {
    30
}
fn d_target_wait() -> u32 {
    72
}

/// `settings.json` in the storage folder. Unknown keys are refused so a typo cannot silently leave a protection off.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    /// Always loopback (section 8.2); anything else makes the gateway refuse to start.
    #[serde(default = "d_bind")]
    pub bind: String,
    /// The Tailscale Serve address the app is opened at, `https://name.tailnet.ts.net`. W4 compares `Origin` and `Host` to it.
    pub origin: String,
    pub rp_id: String,
    /// The login name the Serve identity header must carry (W5). Unset means the header is not checked.
    #[serde(default)]
    pub owner_login: Option<String>,
    #[serde(default)]
    pub account_seq: Option<i64>,
    #[serde(default)]
    pub plan: Option<Config>,
    #[serde(default = "d_session_days")]
    pub session_days: u32,
    #[serde(default = "d_interval")]
    pub check_interval_min: u32,
    #[serde(default = "d_first")]
    pub first_check_after_open_min: u32,
    #[serde(default = "d_post")]
    pub post_close_min: u32,
    /// T2: how long a changed target waits before it is valid, in hours.
    #[serde(default = "d_target_wait")]
    pub target_wait_hours: u32,
    /// Where the built app (`dist`) is served from (W6).
    #[serde(default)]
    pub app_dir: Option<String>,
    /// Where `/data/` files are served from, if separate from the built app.
    #[serde(default)]
    pub data_dir: Option<PathBuf>,
    #[serde(default)]
    pub vapid_subject: Option<String>,
}

impl Settings {
    pub fn plan_config(&self) -> Config {
        self.plan.clone().unwrap_or_default()
    }

    /// `host[:port]` of the origin: the only `Host` the API accepts.
    pub fn host(&self) -> Option<String> {
        self.origin
            .strip_prefix("https://")
            .map(|r| r.trim_end_matches('/').to_string())
            .filter(|h| !h.is_empty() && !h.contains(['/', '@', ' ']))
    }

    pub fn bind_addr(&self) -> Option<SocketAddr> {
        self.bind.parse().ok()
    }

    pub fn load(dir: &Path) -> Result<Settings, Code> {
        let text =
            std::fs::read_to_string(dir.join("settings.json")).map_err(|_| Code::ConfigInvalid)?;
        let s: Settings = serde_json::from_str(&text).map_err(|_| Code::ConfigInvalid)?;
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), Code> {
        let addr = self.bind_addr().ok_or(Code::ConfigInvalid)?;
        if !addr.ip().is_loopback() {
            return Err(Code::ConfigInvalid);
        }
        if self.host().is_none() || self.rp_id.is_empty() {
            return Err(Code::ConfigInvalid);
        }
        if self.data_dir.as_ref().is_some_and(|dir| !dir.is_absolute()) {
            return Err(Code::ConfigInvalid);
        }
        if !self.plan_config().is_valid()
            || self.session_days == 0
            || self.session_days > 90
            || self.check_interval_min == 0
            || self.post_close_min == 0
        {
            return Err(Code::ConfigInvalid);
        }
        Ok(())
    }
}

/// Section 8.2 "시작 거부": the storage folder must not sit inside a git work tree and must not be readable or writable by
/// group or others.
pub fn check_storage(dir: &Path) -> Result<PathBuf, Code> {
    let canon = dir.canonicalize().map_err(|_| Code::ConfigInvalid)?;
    for ancestor in canon.ancestors() {
        if ancestor.join(".git").exists() {
            return Err(Code::ConfigInvalid);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&canon)
            .map_err(|_| Code::ConfigInvalid)?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(Code::ConfigInvalid);
        }
    }
    Ok(canon)
}

#[cfg(test)]
pub(crate) mod tests_support {
    pub(crate) fn tempdir(tag: &str) -> std::path::PathBuf {
        super::tests::tempdir(tag)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Settings {
        serde_json::from_str(
            r#"{"origin":"https://pbl.example.ts.net","rpId":"pbl.example.ts.net"}"#,
        )
        .unwrap()
    }

    #[test]
    fn defaults_are_valid() {
        let s = base();
        assert!(s.validate().is_ok());
        assert_eq!(s.host().as_deref(), Some("pbl.example.ts.net"));
        assert_eq!(s.session_days, 7);
        assert_eq!(s.target_wait_hours, 72);
    }

    #[test]
    fn data_dir_is_optional_and_requires_an_absolute_path() {
        let dir = tempdir("data-dir-settings");
        let settings = dir.join("settings.json");
        let mut config = serde_json::json!({"origin": "https://a.b", "rpId": "a.b"});
        std::fs::write(&settings, config.to_string()).unwrap();
        assert!(Settings::load(&dir).is_ok());

        config["dataDir"] = serde_json::json!("public/data");
        std::fs::write(&settings, config.to_string()).unwrap();
        assert!(matches!(Settings::load(&dir), Err(Code::ConfigInvalid)));

        config["dataDir"] = serde_json::json!(dir.join("missing"));
        std::fs::write(&settings, config.to_string()).unwrap();
        assert!(Settings::load(&dir).is_ok());
    }

    #[test]
    fn a_bind_address_off_loopback_is_refused() {
        for bind in [
            "0.0.0.0:8787",
            "192.168.0.5:8787",
            "[::]:8787",
            "100.64.0.1:80",
            "nonsense",
        ] {
            let mut s = base();
            s.bind = bind.into();
            assert_eq!(s.validate(), Err(Code::ConfigInvalid), "{bind}");
        }
        let mut s = base();
        s.bind = "[::1]:8787".into();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn unknown_keys_and_bad_plan_values_are_refused() {
        assert!(
            serde_json::from_str::<Settings>(
                r#"{"origin":"https://a.b","rpId":"a.b","bnd":"0.0.0.0:1"}"#
            )
            .is_err()
        );
        let mut s = base();
        s.plan = Some(Config {
            slip_bp: 5000,
            ..Config::default()
        });
        assert_eq!(s.validate(), Err(Code::ConfigInvalid));
    }

    #[test]
    fn origin_must_be_https() {
        let mut s = base();
        s.origin = "http://pbl.example.ts.net".into();
        assert_eq!(s.validate(), Err(Code::ConfigInvalid));
    }

    #[cfg(unix)]
    #[test]
    fn storage_must_be_private_and_outside_a_work_tree() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempdir("storage");
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(check_storage(&tmp).is_ok());
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o750)).unwrap();
        assert_eq!(check_storage(&tmp), Err(Code::ConfigInvalid));
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o700)).unwrap();
        // a .git above it
        let repo = tempdir("repo");
        std::fs::create_dir(repo.join(".git")).unwrap();
        let inner = repo.join("inner");
        std::fs::create_dir(&inner).unwrap();
        std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(check_storage(&inner), Err(Code::ConfigInvalid));
    }

    pub(crate) fn tempdir(tag: &str) -> PathBuf {
        let mut b = [0u8; 8];
        getrandom::fill(&mut b).unwrap();
        let p = std::env::temp_dir().join(format!(
            "pbl-gw-{tag}-{}",
            b.iter().map(|x| format!("{x:02x}")).collect::<String>()
        ));
        std::fs::create_dir_all(&p).unwrap();
        p.canonicalize().unwrap()
    }
}
