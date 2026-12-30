//! The functions of Python and JavaScript that change files.

/// Where a function takes the path it changes.
#[derive(Clone, Copy)]
pub(super) enum Shape {
    Delete,
    Write,
    /// Moves its first argument to the second.
    Move,
    /// Writes its second argument.
    Second,
    /// A method of the path itself, or a function of `os` taking it.
    DeleteSelf,
    WriteSelf,
    /// `path.rename(target)` or `os.rename(source, target)`.
    MoveSelf,
    Open,
    /// Writes its first argument, when it has one.
    Export,
    Extract,
}

pub(super) const PYTHON: &[(&str, Shape)] = &[
    ("rmtree", Shape::Delete),
    ("removedirs", Shape::Delete),
    ("remove", Shape::DeleteSelf),
    ("unlink", Shape::DeleteSelf),
    ("rmdir", Shape::DeleteSelf),
    ("rename", Shape::MoveSelf),
    ("renames", Shape::MoveSelf),
    ("replace", Shape::MoveSelf),
    ("move", Shape::Move),
    ("copy", Shape::Second),
    ("copy2", Shape::Second),
    ("copyfile", Shape::Second),
    ("copyfileobj", Shape::Second),
    ("copytree", Shape::Second),
    ("symlink", Shape::Second),
    ("link", Shape::Second),
    ("urlretrieve", Shape::Second),
    ("symlink_to", Shape::WriteSelf),
    ("hardlink_to", Shape::WriteSelf),
    ("write_text", Shape::WriteSelf),
    ("write_bytes", Shape::WriteSelf),
    ("touch", Shape::WriteSelf),
    ("mkdir", Shape::WriteSelf),
    ("chmod", Shape::WriteSelf),
    ("chown", Shape::WriteSelf),
    ("chflags", Shape::WriteSelf),
    ("truncate", Shape::WriteSelf),
    ("makedirs", Shape::Write),
    ("open", Shape::Open),
    ("zipfile", Shape::Open),
    ("extractall", Shape::Extract),
    ("extract", Shape::Extract),
    ("to_csv", Shape::Export),
    ("to_json", Shape::Export),
    ("to_parquet", Shape::Export),
    ("to_excel", Shape::Export),
    ("to_pickle", Shape::Export),
    ("savefig", Shape::Export),
    ("save", Shape::Export),
    ("connect", Shape::Export),
];

pub(super) const JAVASCRIPT: &[(&str, Shape)] = &[
    ("rmsync", Shape::Delete),
    ("rmdirsync", Shape::Delete),
    ("unlinksync", Shape::Delete),
    ("removesync", Shape::Delete),
    ("rm", Shape::Delete),
    ("rmdir", Shape::Delete),
    ("unlink", Shape::Delete),
    ("rimraf", Shape::Delete),
    ("renamesync", Shape::Move),
    ("rename", Shape::Move),
    ("copyfilesync", Shape::Second),
    ("copyfile", Shape::Second),
    ("cpsync", Shape::Second),
    ("cp", Shape::Second),
    ("symlinksync", Shape::Second),
    ("symlink", Shape::Second),
    ("linksync", Shape::Second),
    ("writefilesync", Shape::Write),
    ("writefile", Shape::Write),
    ("writetextfile", Shape::Write),
    ("writetextfilesync", Shape::Write),
    ("appendfilesync", Shape::Write),
    ("appendfile", Shape::Write),
    ("createwritestream", Shape::Write),
    ("truncatesync", Shape::Write),
    ("truncate", Shape::Write),
    ("mkdirsync", Shape::Write),
    ("mkdir", Shape::Write),
    ("chmodsync", Shape::Write),
    ("chownsync", Shape::Write),
    ("chmod", Shape::Write),
    ("chown", Shape::Write),
    ("opensync", Shape::Open),
    ("open", Shape::Open),
    ("database", Shape::Export),
    ("databasesync", Shape::Export),
];

/// Names that also belong to strings, lists and other everyday objects: only
/// a file module, or an import, makes them file operations.
pub(super) const AMBIGUOUS: &[&str] = &[
    "remove", "replace", "copy", "move", "link", "connect", "extract", "open", "rename", "save",
    "database", "cp", "rm", "truncate", "touch",
];

pub(super) const FILE_MODULES: &[&str] = &[
    "os", "shutil", "fs", "fsp", "promises", "deno", "bun", "io", "codecs", "gzip", "bz2", "lzma",
    "tarfile", "aiofiles", "sqlite3",
];
