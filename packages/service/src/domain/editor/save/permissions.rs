use std::fs::File;
use std::io;
use std::os::unix::fs::MetadataExt;

pub(super) fn preserve(
    source: &File,
    staged: &File,
    original: &std::fs::Metadata,
) -> io::Result<()> {
    let replacement = staged.metadata()?;
    if (original.uid(), original.gid()) != (replacement.uid(), replacement.gid()) {
        return Err(io::Error::other("Cannot preserve file owner and group"));
    }
    staged.set_permissions(original.permissions())?;
    copy_attributes(source, staged)
}

#[cfg(target_os = "macos")]
fn copy_attributes(source: &File, staged: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: both descriptors remain open throughout the call. A null state
    // asks copyfile to manage its own state. Never copy data, flags or times.
    let result = unsafe {
        libc::fcopyfile(
            source.as_raw_fd(),
            staged.as_raw_fd(),
            std::ptr::null_mut(),
            libc::COPYFILE_ACL | libc::COPYFILE_XATTR,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinuxXattrPolicy {
    /// Standard user/ACL attributes: copy verbatim to the staged file.
    Copy,
    /// SELinux labels can differ from the parent directory's default when a
    /// file was moved from `/tmp`, downloads, or a container. Try preserving
    /// them, but keep the staged file's default context if unprivileged
    /// relabeling is denied or unsupported.
    TryCopyOrKeepDefault,
    /// Privileged security/system attributes (e.g. `security.capability`):
    /// refuse the save unless the staged file already carries the exact value.
    MustMatchInherited,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn classify_linux_xattr(name: &[u8]) -> LinuxXattrPolicy {
    if name == b"system.posix_acl_access" || name.starts_with(b"user.") {
        LinuxXattrPolicy::Copy
    } else if name == b"security.selinux" {
        LinuxXattrPolicy::TryCopyOrKeepDefault
    } else {
        LinuxXattrPolicy::MustMatchInherited
    }
}

#[cfg(target_os = "linux")]
fn copy_attributes(source: &File, staged: &File) -> io::Result<()> {
    use rustix::fs::{fgetxattr, flistxattr, fremovexattr, fsetxattr, XattrFlags};
    use rustix::io::Errno;

    // Linux limits each list and each value to 64 KiB. Do not silently
    // inherit an ACL from the directory or transfer executable capabilities.
    const ACL: &[u8] = b"system.posix_acl_access";
    let mut names = vec![0; 65536];
    let len = match flistxattr(source, &mut names[..]) {
        Err(Errno::NOTSUP) => return Ok(()),
        result => result?,
    };
    if !names[..len].split(|b| *b == 0).any(|name| name == ACL) {
        match fremovexattr(staged, ACL) {
            Ok(()) | Err(Errno::NODATA | Errno::NOTSUP) => {}
            Err(error) => return Err(error.into()),
        }
    }
    for name in names[..len]
        .split(|b| *b == 0)
        .filter(|name| !name.is_empty())
    {
        let mut bytes = vec![0; 65536];
        let count = fgetxattr(source, name, &mut bytes[..])?;
        match classify_linux_xattr(name) {
            LinuxXattrPolicy::Copy => {
                fsetxattr(staged, name, &bytes[..count], XattrFlags::empty())?;
            }
            LinuxXattrPolicy::TryCopyOrKeepDefault => {
                match fsetxattr(staged, name, &bytes[..count], XattrFlags::empty()) {
                    Ok(()) | Err(Errno::PERM | Errno::ACCES | Errno::NOTSUP | Errno::OPNOTSUPP) => {
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            LinuxXattrPolicy::MustMatchInherited => {
                let mut inherited = vec![0; 65536];
                let size = match fgetxattr(staged, name, &mut inherited[..]) {
                    Ok(size) => size,
                    Err(Errno::NODATA) => {
                        return Err(io::Error::other(
                            "Cannot preserve protected file attributes",
                        ));
                    }
                    Err(error) => return Err(error.into()),
                };
                if inherited[..size] != bytes[..count] {
                    return Err(io::Error::other(
                        "Cannot preserve protected file attributes",
                    ));
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{classify_linux_xattr, LinuxXattrPolicy};

    #[test]
    fn linux_xattr_policy_distinguishes_user_selinux_and_privileged_attributes() {
        assert_eq!(
            classify_linux_xattr(b"system.posix_acl_access"),
            LinuxXattrPolicy::Copy
        );
        assert_eq!(
            classify_linux_xattr(b"user.cadencr.tag"),
            LinuxXattrPolicy::Copy
        );
        assert_eq!(
            classify_linux_xattr(b"security.selinux"),
            LinuxXattrPolicy::TryCopyOrKeepDefault
        );
        assert_eq!(
            classify_linux_xattr(b"security.capability"),
            LinuxXattrPolicy::MustMatchInherited
        );
        assert_eq!(
            classify_linux_xattr(b"security.ima"),
            LinuxXattrPolicy::MustMatchInherited
        );
        assert_eq!(
            classify_linux_xattr(b"trusted.overlay.opaque"),
            LinuxXattrPolicy::MustMatchInherited
        );
    }
}
