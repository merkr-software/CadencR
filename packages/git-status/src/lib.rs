//! Read Git porcelain v2 without running commands or resolving repository paths.

mod parsing;
mod porcelain;

pub use parsing::parse_porcelain_v2;
pub use porcelain::parse_porcelain_v2_entries;
