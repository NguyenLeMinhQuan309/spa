//! Treatment packages (gói liệu trình): templates for sale, what customers
//! own and how many sessions remain, plus the prepaid wallet (thẻ trả
//! trước). Selling, using and topping up all happen in the invoice
//! transaction (`modules::invoice`); this module manages templates and reads
//! balances.

pub mod dto;
pub mod handler;
pub mod repo;
pub mod service;
