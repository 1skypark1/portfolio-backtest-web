//! Identifiers built from caller-supplied random bytes (the crate itself never draws randomness).

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// 26 Crockford base32 characters from 16 bytes (the 128 bits fill 26 groups of 5 bits, the first group using 3 bits).
fn crockford26(bytes: &[u8; 16]) -> String {
    let mut n = u128::from_be_bytes(*bytes);
    let mut out = [0u8; 26];
    for slot in out.iter_mut().rev() {
        *slot = CROCKFORD[(n & 31) as usize];
        n >>= 5;
    }
    String::from_utf8(out.to_vec()).expect("ascii")
}

/// `clientOrderId`: `pbl1-` plus 26 random Crockford base32 characters, 31 in all (section 8.3, assumption A3). It
/// carries no account, amount or symbol information.
pub fn client_order_id(random: &[u8; 16]) -> String {
    format!("pbl1-{}", crockford26(random))
}

pub fn is_client_order_id(s: &str) -> bool {
    s.len() == 31 && s.starts_with("pbl1-") && s[5..].bytes().all(|b| CROCKFORD.contains(&b))
}

/// A ULID (`planId`): 48-bit millisecond time and 80 random bits, 26 characters, sorting by creation time.
pub fn ulid(ms: u64, random: &[u8; 10]) -> String {
    let n: u128 = u128::from(ms & 0xFFFF_FFFF_FFFF) << 80;
    let mut low: u128 = 0;
    for b in random {
        low = (low << 8) | u128::from(*b);
    }
    crockford26(&(n | low).to_be_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_order_id_shape() {
        let id = client_order_id(&[0xAB; 16]);
        assert_eq!(id.len(), 31);
        assert!(is_client_order_id(&id));
        assert!(!is_client_order_id("pbl1-ABC"));
        assert!(!is_client_order_id(&format!("pbl2-{}", &id[5..])));
        assert!(!is_client_order_id(&format!("pbl1-{}U", &id[5..30]))); // U is not in the alphabet
        assert_ne!(client_order_id(&[1; 16]), client_order_id(&[2; 16]));
    }

    #[test]
    fn ulid_sorts_by_time() {
        let a = ulid(1_000, &[0xFF; 10]);
        let b = ulid(1_001, &[0x00; 10]);
        assert_eq!(a.len(), 26);
        assert!(a < b);
        assert_eq!(ulid(0, &[0; 10]), "00000000000000000000000000");
    }
}
