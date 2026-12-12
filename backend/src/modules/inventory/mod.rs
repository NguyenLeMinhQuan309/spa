//! Products, service materials (định mức), stock levels, goods receipts
//! (nhập kho) and stocktakes (kiểm kho). `stock_movements` is the source of
//! truth; `stock_levels` is a cache written in the same transaction
//! (see `invoice::repo::move_stock`).

pub mod dto;
pub mod handler;
pub mod repo;
pub mod service;

/// Stock quantities travel as `f64` in JSON but are handled as thousandths
/// (`numeric(12,3)`) internally so arithmetic stays exact.
pub fn to_milli(v: f64, field: &str, allow_zero: bool) -> crate::error::AppResult<i64> {
    if !v.is_finite() || v < 0.0 || v > 1_000_000_000.0 || (!allow_zero && v == 0.0) {
        let rule = if allow_zero { ">= 0" } else { "> 0" };
        return Err(crate::error::AppError::bad(format!(
            "{field} must be {rule} and at most 1,000,000,000"
        )));
    }
    Ok((v * 1000.0).round() as i64)
}

#[cfg(test)]
mod tests {
    use super::to_milli;

    #[test]
    fn milli() {
        assert_eq!(to_milli(1.5, "q", false).unwrap(), 1500);
        assert_eq!(to_milli(0.0125, "q", false).unwrap(), 13);
        assert_eq!(to_milli(0.0, "q", true).unwrap(), 0);
        assert!(to_milli(0.0, "q", false).is_err());
        assert!(to_milli(-1.0, "q", true).is_err());
        assert!(to_milli(f64::NAN, "q", true).is_err());
    }
}
