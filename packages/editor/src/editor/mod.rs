//! The files of a project: reads, writes, searches, tree and previews, each
//! within the paths its caller may reach.

mod content_search;
pub mod document_routes;
mod file_search;
pub mod file_size;
pub mod format;
mod format_catalog;
pub mod image_routes;
pub mod mutation_routes;
pub mod path_resolve;
pub mod routes;
mod save;
mod service;
#[cfg(test)]
mod service_tests;
mod tree_all;
mod tree_count;
pub mod watcher;
mod workbook_recalc;
