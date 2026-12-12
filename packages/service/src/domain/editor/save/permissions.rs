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
        if name == ACL || name.starts_with(b"user.") {
            fsetxattr(staged, name, &bytes[..count], XattrFlags::empty())?;
        } else {
            let mut inherited = vec![0; 65536];
            let size = fgetxattr(staged, name, &mut inherited[..])?;
            if inherited[..size] != bytes[..count] {
                return Err(io::Error::other(
                    "Cannot preserve protected file attributes",
                ));
            }
        }
    }
    Ok(())
}
