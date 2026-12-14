use std::sync::Arc;

use sqlx::PgPool;

use crate::{auth::jwt::JwtKeys, config::Config, push::Push, realtime::Hub, sms::Sms};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub cfg: Arc<Config>,
    pub jwt: Arc<JwtKeys>,
    pub hub: Hub,
    pub push: Push,
    pub sms: Sms,
}
