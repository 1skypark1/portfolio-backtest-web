use serde::{Deserialize, Deserializer};

/// A value that must never be printed: tokens, client id/secret, account numbers.
/// `Debug` prints a fixed marker; there is no `Display` and no `Serialize`.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Secret {
        Secret(value.into())
    }
    /// The only way to read the value. Call it at the point of use (header, form body) and nowhere else.
    pub fn expose(&self) -> &str {
        &self.0
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(<redacted>)")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Secret, D::Error> {
        String::deserialize(d).map(Secret)
    }
}

/// Toss OAuth2 client credentials. The caller reads them from the service user's Keychain.
#[derive(Clone)]
pub struct ClientCredentials {
    client_id: Secret,
    client_secret: Secret,
}

impl ClientCredentials {
    pub fn new(client_id: Secret, client_secret: Secret) -> ClientCredentials {
        ClientCredentials {
            client_id,
            client_secret,
        }
    }
    pub(crate) fn client_id(&self) -> &Secret {
        &self.client_id
    }
    pub(crate) fn client_secret(&self) -> &Secret {
        &self.client_secret
    }
}

impl std::fmt::Debug for ClientCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ClientCredentials { <redacted> }")
    }
}
