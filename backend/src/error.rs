use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    BadRequest(String),
    #[error("unauthorized")]
    Unauthorized,
    #[error("forbidden")]
    Forbidden,
    #[error("not found")]
    NotFound,
    #[error("{0}")]
    Conflict(String),
    /// 400 with machine-readable details, e.g. which appointment item is wrong.
    #[error("{0}")]
    BadRequestWith(String, serde_json::Value),
    /// 409 with machine-readable details, e.g. which appointment item clashed.
    #[error("{0}")]
    ConflictWith(String, serde_json::Value),
    /// 429, e.g. OTP codes requested too often.
    #[error("{0}")]
    TooManyRequests(String),
    /// 503: a provider we depend on (SMS) failed.
    #[error("{0}")]
    Unavailable(String),
    #[error("internal error: {0}")]
    Internal(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn bad(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }

    fn parts(&self) -> (StatusCode, &'static str) {
        match self {
            Self::BadRequest(_) | Self::BadRequestWith(..) => (StatusCode::BAD_REQUEST, "bad_request"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Self::Conflict(_) | Self::ConflictWith(..) => (StatusCode::CONFLICT, "conflict"),
            Self::TooManyRequests(_) => (StatusCode::TOO_MANY_REQUESTS, "too_many_requests"),
            Self::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, "unavailable"),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = self.parts();
        let message = match &self {
            Self::Internal(detail) => {
                tracing::error!(%detail, "internal error");
                "internal error".to_string()
            }
            other => other.to_string(),
        };
        let body = match self {
            Self::ConflictWith(_, details) | Self::BadRequestWith(_, details) => {
                json!({ "error": { "code": code, "message": message, "details": details } })
            }
            _ => json!({ "error": { "code": code, "message": message } }),
        };
        (status, Json(body)).into_response()
    }
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::RowNotFound = e {
            return Self::NotFound;
        }
        if let sqlx::Error::Database(db) = &e {
            let constraint = db.constraint().unwrap_or("").to_string();
            match db.code().as_deref() {
                Some("23505") => return Self::Conflict(format!("duplicate value ({constraint})")),
                // EXCLUDE constraint: overlapping appointment for staff or room.
                Some("23P01") => {
                    let what = if constraint.contains("room") {
                        "the room is already booked at this time"
                    } else if constraint.contains("staff") {
                        "the staff member is already booked at this time"
                    } else {
                        "time slot overlaps an existing booking"
                    };
                    return Self::Conflict(what.into());
                }
                Some("23503") => return Self::bad("referenced record does not exist"),
                Some("23514") => {
                    return Self::bad(format!("check constraint failed ({constraint})"));
                }
                _ => {}
            }
        }
        Self::Internal(e.to_string())
    }
}

impl From<axum::extract::rejection::JsonRejection> for AppError {
    fn from(r: axum::extract::rejection::JsonRejection) -> Self {
        Self::BadRequest(r.body_text())
    }
}

impl From<axum::extract::rejection::PathRejection> for AppError {
    fn from(r: axum::extract::rejection::PathRejection) -> Self {
        Self::BadRequest(r.body_text())
    }
}

impl From<axum::extract::rejection::QueryRejection> for AppError {
    fn from(r: axum::extract::rejection::QueryRejection) -> Self {
        Self::BadRequest(r.body_text())
    }
}
