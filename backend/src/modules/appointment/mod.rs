//! Appointments (lịch hẹn). Double booking of a staff member or room is
//! prevented by EXCLUDE constraints in the database (→ 409), not by code.

pub mod dto;
pub mod handler;
pub mod repo;
pub mod service;
