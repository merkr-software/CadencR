//! Contracts and shared defaults for the host and agent runtime adapters.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

pub mod adapter;
pub mod config_migration;
pub mod question_answers;
