//! File-name matching and ranking for the editor. The host owns the walk.

mod file_search;

pub use file_search::{fuzzy, recent};
