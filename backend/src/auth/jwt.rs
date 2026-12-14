use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    /// user id
    pub sub: Uuid,
    /// tenant id
    pub tid: Uuid,
    /// role permissions at the time of issue (refreshed with the token)
    pub perms: Vec<String>,
    pub iat: i64,
    pub exp: i64,
    /// `None` for staff; `Some("customer")` for a customer signed in by OTP,
    /// whose `sub` is the customer id. Staff extractors reject customer
    /// tokens and the other way round.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typ: Option<String>,
}

pub const CUSTOMER: &str = "customer";

pub struct JwtKeys {
    enc: EncodingKey,
    dec: DecodingKey,
    validation: Validation,
}

impl JwtKeys {
    pub fn new(secret: &[u8]) -> Result<Self, jsonwebtoken::errors::Error> {
        Ok(Self {
            enc: EncodingKey::from_secret(secret)?,
            dec: DecodingKey::from_secret(secret)?,
            validation: Validation::new(Algorithm::HS256),
        })
    }

    pub fn sign(&self, claims: &Claims) -> Result<String, jsonwebtoken::errors::Error> {
        encode(&Header::new(Algorithm::HS256), claims, &self.enc)
    }

    pub fn verify(&self, token: &str) -> Result<Claims, jsonwebtoken::errors::Error> {
        decode::<Claims>(token, &self.dec, &self.validation).map(|d| d.claims)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys() -> JwtKeys {
        JwtKeys::new(b"test-secret-test-secret-test-secret!").unwrap()
    }

    fn claims(exp_offset: i64) -> Claims {
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        Claims {
            sub: Uuid::now_v7(),
            tid: Uuid::now_v7(),
            perms: vec!["*".into()],
            iat: now,
            exp: now + exp_offset,
            typ: None,
        }
    }

    #[test]
    fn roundtrip() {
        let k = keys();
        let c = claims(60);
        let back = k.verify(&k.sign(&c).unwrap()).unwrap();
        assert_eq!((back.sub, back.tid), (c.sub, c.tid));
    }

    #[test]
    fn expired_is_rejected() {
        let k = keys();
        assert!(k.verify(&k.sign(&claims(-3600)).unwrap()).is_err());
    }

    #[test]
    fn wrong_key_is_rejected() {
        let token = keys().sign(&claims(60)).unwrap();
        let other = JwtKeys::new(b"another-secret-another-secret-12345").unwrap();
        assert!(other.verify(&token).is_err());
    }
}
