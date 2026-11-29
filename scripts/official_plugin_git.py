"""Bounded read-only access to tracked Git objects. Candidate content stays data."""
import re
import subprocess
import threading

from official_plugin_pack import fail

MAX_FILE = 32 * 1024 * 1024
MAX_TREE = 64 * 1024 * 1024


def git(repo, *args):
    return subprocess.check_output(
        ["git", "-C", repo, *args], stderr=subprocess.DEVNULL, timeout=30)


def read_blobs(repo, objects, *, max_file=MAX_FILE, max_tree=MAX_TREE):
    process = subprocess.Popen(["git", "-C", repo, "cat-file", "--batch"],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    timer = threading.Timer(60, process.kill)
    timer.start()
    remaining = max_tree
    try:
        for name, object_id in objects:
            if not re.fullmatch("[0-9a-f]{40}", object_id):
                fail("invalid tracked blob identity")
            process.stdin.write(object_id.encode() + b"\n")
            process.stdin.flush()
            header = process.stdout.readline(128).split()
            if (len(header) != 3 or header[:2] != [object_id.encode(), b"blob"]
                    or not header[2].isdigit()):
                fail("invalid tracked blob response")
            size = int(header[2])
            if size > max_file or size > remaining:
                fail("source payload exceeds preparation limit")
            remaining -= size
            data = process.stdout.read(size)
            if len(data) != size or process.stdout.read(1) != b"\n":
                fail("incomplete tracked blob response")
            yield name, data
        process.stdin.close()
        if process.wait(timeout=30) != 0:
            fail("tracked blob snapshot failed")
    finally:
        timer.cancel()
        timer.join()
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        process.stdin.close()
        process.stdout.close()


def tracked_tree(repo, commit, directory):
    """Every tracked entry below `directory`: relative path -> (mode, type, object id)."""
    actual = {}
    for record in git(repo, "ls-tree", "-r", "-z", commit, "--", directory + "/").split(b"\0"):
        if not record:
            continue
        header, path = record.decode().split("\t", 1)
        file_mode, file_type, object_id = header.split()
        actual[path.removeprefix(directory + "/")] = (file_mode, file_type, object_id)
    return actual
