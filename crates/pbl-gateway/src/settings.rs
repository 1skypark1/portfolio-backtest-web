//! The gateway's settings file and the start-refusal checks of section 8.2.

use pbl_account::code::Code;
use pbl_account::config::Config;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug)]
pub(crate) enum ConfigRefusal {
    StorageUnavailable,
    StorageInWorkTree,
    StoragePermissions,
    SettingsUnreadable,
    InvalidJson,
    UnknownField,
    MissingField,
    DuplicateField,
    InvalidValue(Option<&'static str>),
    BindNotLoopback,
    AppDirUnavailable,
    AppDirOverlap,
    LaunchdSocketMissing,
    LaunchdSocketMismatch,
    TokenLockUnavailable,
    LedgerUnavailable,
    WebauthnConfig,
    AdminSocketUnavailable,
    HttpSocketUnavailable,
}

impl fmt::Display for ConfigRefusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::StorageUnavailable => "STORAGE_UNAVAILABLE",
            Self::StorageInWorkTree => "STORAGE_IN_WORK_TREE",
            Self::StoragePermissions => "STORAGE_PERMISSIONS",
            Self::SettingsUnreadable => "SETTINGS_UNREADABLE",
            Self::InvalidJson => "INVALID_JSON",
            Self::UnknownField => "UNKNOWN_FIELD",
            Self::MissingField => "MISSING_FIELD",
            Self::DuplicateField => "DUPLICATE_FIELD",
            Self::InvalidValue(Some(field)) => return write!(f, "INVALID_VALUE field={field}"),
            Self::InvalidValue(None) => "INVALID_VALUE",
            Self::BindNotLoopback => "BIND_NOT_LOOPBACK field=bind",
            Self::AppDirUnavailable => "APP_DIR_UNAVAILABLE field=appDir",
            Self::AppDirOverlap => "APP_DIR_OVERLAP field=appDir",
            Self::LaunchdSocketMissing => "LAUNCHD_SOCKET_MISSING",
            Self::LaunchdSocketMismatch => "LAUNCHD_SOCKET_MISMATCH field=bind",
            Self::TokenLockUnavailable => "TOKEN_LOCK_UNAVAILABLE",
            Self::LedgerUnavailable => "LEDGER_UNAVAILABLE",
            Self::WebauthnConfig => "WEBAUTHN_CONFIG",
            Self::AdminSocketUnavailable => "ADMIN_SOCKET_UNAVAILABLE",
            Self::HttpSocketUnavailable => "HTTP_SOCKET_UNAVAILABLE",
        })
    }
}

impl ConfigRefusal {
    fn from_json(error: serde_json::Error) -> Self {
        if !error.is_data() {
            return Self::InvalidJson;
        }
        // Serde JSON exposes a data-error category, but not Serde's individual schema errors.
        // Match only its fixed prefixes and discard the entire diagnostic.
        let message = error.to_string();
        if message.starts_with("unknown field `") {
            Self::UnknownField
        } else if message.starts_with("missing field `") {
            Self::MissingField
        } else if message.starts_with("duplicate field `") {
            Self::DuplicateField
        } else {
            Self::InvalidValue(fields::from_marker(&message))
        }
    }
}

// Attach a top-level field to a value error without changing the schema or reading the value
// again. The same literals generate the markers and the allowlist used to read them.
mod fields {
    use serde::de::{Deserialize, Deserializer, Error};

    macro_rules! field_diagnostics {
        ($($name:ident => $field:literal),+ $(,)?) => {
            $(
                pub(super) fn $name<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
                    deserializer: D,
                ) -> Result<T, D::Error> {
                    T::deserialize(deserializer).map_err(|error| {
                        if is_value_error(&error.to_string()) {
                            D::Error::custom(concat!("pbl invalid setting: ", $field, "."))
                        } else {
                            error
                        }
                    })
                }
            )+

            pub(super) fn from_marker(message: &str) -> Option<&'static str> {
                $(
                    if message.starts_with(concat!("pbl invalid setting: ", $field, ".")) {
                        return Some($field);
                    }
                )+
                None
            }
        };
    }

    fn is_value_error(message: &str) -> bool {
        [
            "invalid type:",
            "invalid value:",
            "invalid length",
            "number out of range",
            // Decimal errors from the plan's monetary fields.
            "not a decimal string",
            "more than 6 fractional digits",
            "amount out of range",
        ]
        .iter()
        .any(|prefix| message.starts_with(prefix))
    }

    field_diagnostics! {
        bind => "bind",
        origin => "origin",
        rp_id => "rpId",
        owner_login => "ownerLogin",
        account_seq => "accountSeq",
        plan => "plan",
        session_days => "sessionDays",
        check_interval_min => "checkIntervalMin",
        first_check_after_open_min => "firstCheckAfterOpenMin",
        post_close_min => "postCloseMin",
        target_wait_hours => "targetWaitHours",
        app_dir => "appDir",
        data_dir => "dataDir",
        vapid_subject => "vapidSubject",
    }
}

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
    #[serde(default = "d_bind", deserialize_with = "fields::bind")]
    pub bind: String,
    /// The Tailscale Serve address the app is opened at, `https://name.tailnet.ts.net`. W4 compares `Origin` and `Host` to it.
    #[serde(deserialize_with = "fields::origin")]
    pub origin: String,
    #[serde(deserialize_with = "fields::rp_id")]
    pub rp_id: String,
    /// The login name the Serve identity header must carry (W5). Unset means the header is not checked.
    #[serde(default, deserialize_with = "fields::owner_login")]
    pub owner_login: Option<String>,
    #[serde(default, deserialize_with = "fields::account_seq")]
    pub account_seq: Option<i64>,
    #[serde(default, deserialize_with = "fields::plan")]
    pub plan: Option<Config>,
    #[serde(default = "d_session_days", deserialize_with = "fields::session_days")]
    pub session_days: u32,
    #[serde(
        default = "d_interval",
        deserialize_with = "fields::check_interval_min"
    )]
    pub check_interval_min: u32,
    #[serde(
        default = "d_first",
        deserialize_with = "fields::first_check_after_open_min"
    )]
    pub first_check_after_open_min: u32,
    #[serde(default = "d_post", deserialize_with = "fields::post_close_min")]
    pub post_close_min: u32,
    /// T2: how long a changed target waits before it is valid, in hours.
    #[serde(
        default = "d_target_wait",
        deserialize_with = "fields::target_wait_hours"
    )]
    pub target_wait_hours: u32,
    /// Where the built app (`dist`) is served from (W6).
    #[serde(default, deserialize_with = "fields::app_dir")]
    pub app_dir: Option<String>,
    /// Where `/data/` files are served from, if separate from the built app.
    #[serde(default, deserialize_with = "fields::data_dir")]
    pub data_dir: Option<PathBuf>,
    #[serde(default, deserialize_with = "fields::vapid_subject")]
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
        Self::load_with_reason(dir).map_err(|_| Code::ConfigInvalid)
    }

    pub(crate) fn load_with_reason(dir: &Path) -> Result<Settings, ConfigRefusal> {
        let text = std::fs::read_to_string(dir.join("settings.json"))
            .map_err(|_| ConfigRefusal::SettingsUnreadable)?;
        let s: Settings = serde_json::from_str(&text).map_err(ConfigRefusal::from_json)?;
        s.validate_with_reason()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), Code> {
        self.validate_with_reason().map_err(|_| Code::ConfigInvalid)
    }

    fn validate_with_reason(&self) -> Result<(), ConfigRefusal> {
        use ConfigRefusal::InvalidValue;
        let addr = self.bind_addr().ok_or(InvalidValue(Some("bind")))?;
        if !addr.ip().is_loopback() {
            return Err(ConfigRefusal::BindNotLoopback);
        }
        if self.host().is_none() {
            return Err(InvalidValue(Some("origin")));
        }
        if self.rp_id.is_empty() {
            return Err(InvalidValue(Some("rpId")));
        }
        if self.data_dir.as_ref().is_some_and(|dir| !dir.is_absolute()) {
            return Err(InvalidValue(Some("dataDir")));
        }
        if !self.plan_config().is_valid() {
            return Err(InvalidValue(Some("plan")));
        }
        if self.session_days == 0 || self.session_days > 90 {
            return Err(InvalidValue(Some("sessionDays")));
        }
        if self.check_interval_min == 0 {
            return Err(InvalidValue(Some("checkIntervalMin")));
        }
        if self.post_close_min == 0 {
            return Err(InvalidValue(Some("postCloseMin")));
        }
        Ok(())
    }
}

/// Section 8.2 "시작 거부": the storage folder must not sit inside a git work tree and must not be readable or writable by
/// group or others.
pub fn check_storage(dir: &Path) -> Result<PathBuf, Code> {
    check_storage_with_reason(dir).map_err(|_| Code::ConfigInvalid)
}

pub(crate) fn check_storage_with_reason(dir: &Path) -> Result<PathBuf, ConfigRefusal> {
    let canon = dir
        .canonicalize()
        .map_err(|_| ConfigRefusal::StorageUnavailable)?;
    for ancestor in canon.ancestors() {
        if ancestor.join(".git").exists() {
            return Err(ConfigRefusal::StorageInWorkTree);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&canon)
            .map_err(|_| ConfigRefusal::StorageUnavailable)?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(ConfigRefusal::StoragePermissions);
        }
    }
    Ok(canon)
}

#[cfg(test)]
pub(crate) mod tests_support {
    pub(crate) use super::tests::{TempDir, tempdir};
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

    /// A test folder that is removed when it goes out of scope, after a pass and after a panic.
    pub(crate) struct TempDir(PathBuf);

    impl std::ops::Deref for TempDir {
        type Target = std::path::Path;
        fn deref(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl AsRef<std::path::Path> for TempDir {
        fn as_ref(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    pub(crate) fn tempdir(tag: &str) -> TempDir {
        let mut b = [0u8; 8];
        getrandom::fill(&mut b).unwrap();
        let p = std::env::temp_dir().join(format!(
            "pbl-gw-{tag}-{}",
            b.iter().map(|x| format!("{x:02x}")).collect::<String>()
        ));
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p.canonicalize().unwrap())
    }
}
