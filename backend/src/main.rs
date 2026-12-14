#[macro_use]
mod util;
mod auth;
mod config;
mod error;
mod extract;
mod idem;
mod jobs;
mod modules;
mod push;
mod realtime;
mod sms;
mod state;

use std::sync::Arc;

use axum::{
    Router,
    http::{HeaderValue, Method, header},
    routing::get,
};
use sqlx::postgres::PgPoolOptions;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use tracing_subscriber::EnvFilter;
use uuid::Uuid;

use crate::{auth::jwt::JwtKeys, config::Config, state::AppState};

const USAGE: &str = "usage:
  backend                                         run the API server
  backend create-admin <tenant> <username> <password> [branch]
                                                  create a tenant with its first branch and an admin user
  backend vapid-keys                              print a new VAPID key pair for Web Push";

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("vapid-keys") {
        let (private, public) = push::Vapid::generate();
        println!("VAPID_PRIVATE_KEY={private}\n# public key (sent to browsers by GET /v1/push/public-key): {public}");
        return Ok(());
    }
    let cfg = Config::from_env()?;
    let pool = PgPoolOptions::new()
        .max_connections(20)
        .connect(&cfg.database_url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;

    match args.first().map(String::as_str) {
        None => serve(cfg, pool).await,
        Some("create-admin") if (4..=5).contains(&args.len()) => {
            create_admin(
                &pool,
                &args[1],
                &args[2],
                &args[3],
                args.get(4).map(String::as_str),
            )
            .await
        }
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    }
}

async fn serve(cfg: Config, pool: sqlx::PgPool) -> Result<(), Box<dyn std::error::Error>> {
    let jwt = JwtKeys::new(cfg.jwt_secret.as_bytes())?;
    let cors = CorsLayer::new()
        .allow_origin(cfg.cors_origin.parse::<HeaderValue>()?)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::HeaderName::from_static("idempotency-key"),
        ])
        // The refresh token travels in a cookie.
        .allow_credentials(true);

    let bind = cfg.bind_addr.clone();
    let vapid = match &cfg.vapid_private_key {
        Some(k) => Some(push::Vapid::new(k, cfg.vapid_subject.clone())?),
        None => {
            tracing::warn!("VAPID_PRIVATE_KEY not set: Web Push is disabled");
            None
        }
    };
    let hub = realtime::Hub::default();
    let push = push::Push::new(pool.clone(), hub.clone(), vapid, cfg.push_extra_hosts.clone());
    let sms = sms::Sms::new(cfg.sms_webhook_url.as_deref(), cfg.sms_webhook_token.clone())?;
    if !sms.enabled() {
        tracing::warn!("SMS_WEBHOOK_URL not set: OTP codes and reminders are only logged");
    }
    jobs::spawn(pool.clone(), push.clone(), sms.clone());
    let state = AppState {
        push,
        sms,
        pool,
        cfg: Arc::new(cfg),
        jwt: Arc::new(jwt),
        hub,
    };
    let app = Router::new()
        .route("/healthz", get(healthz))
        .nest(
            "/v1",
            auth::routes()
                .merge(modules::routes())
                .merge(realtime::routes()),
        )
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!("listening on {bind}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn healthz(
    axum::extract::State(st): axum::extract::State<AppState>,
) -> axum::http::StatusCode {
    match sqlx::query("SELECT 1").execute(&st.pool).await {
        Ok(_) => axum::http::StatusCode::OK,
        Err(_) => axum::http::StatusCode::SERVICE_UNAVAILABLE,
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutting down");
}

async fn create_admin(
    pool: &sqlx::PgPool,
    tenant_name: &str,
    username: &str,
    password: &str,
    branch_name: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    if password.len() < 8 {
        return Err("password must be at least 8 characters".into());
    }
    let hash = auth::password::hash(password).map_err(|e| e.to_string())?;
    let (tenant_id, branch_id, role_id, user_id) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );

    let mut tx = pool.begin().await?;
    sqlx::query("INSERT INTO tenants (id, name) VALUES ($1, $2)")
        .bind(tenant_id)
        .bind(tenant_name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO branches (id, tenant_id, name) VALUES ($1, $2, $3)")
        .bind(branch_id)
        .bind(tenant_id)
        .bind(branch_name.unwrap_or("Chi nhánh chính"))
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO roles (id, tenant_id, name, permissions) VALUES ($1, $2, 'Quản trị', '{*}')",
    )
    .bind(role_id)
    .bind(tenant_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO users (id, tenant_id, username, password_hash, role_id) VALUES ($1, $2, $3, $4, $5)")
        .bind(user_id)
        .bind(tenant_id)
        .bind(username)
        .bind(hash)
        .bind(role_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    println!("tenant_id = {tenant_id}\nbranch_id = {branch_id}\nuser_id   = {user_id}");
    println!("Log in with POST /v1/auth/login {{\"tenant_id\", \"username\", \"password\"}}.");
    Ok(())
}
