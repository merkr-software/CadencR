"""Runs a command in a pseudo-terminal of a fixed size and bridges it to stdio.

    python3 -I pty_run.py <cols> <rows> [--no-echo] -- <command> [args...]

Bytes on stdin go to the terminal; the terminal's output goes to stdout. The
bench uses it to drive the bare `claude` TUI the way a terminal would. With
--no-echo the terminal starts without its own echo, so keys typed before the
program reads them never show unless the program draws them.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def main() -> int:
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    no_echo = "--no-echo" in sys.argv[3 : sys.argv.index("--")]
    command = sys.argv[sys.argv.index("--") + 1 :]
    pid, fd = pty.fork()
    if pid == 0:
        if no_echo:
            attrs = termios.tcgetattr(0)
            attrs[3] &= ~termios.ECHO
            termios.tcsetattr(0, termios.TCSANOW, attrs)
        os.execvp(command[0], command)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    os.kill(pid, signal.SIGWINCH)
    stdin = sys.stdin.fileno()
    stdout = sys.stdout.fileno()
    open_stdin = True
    while True:
        watched = [fd, stdin] if open_stdin else [fd]
        readable, _, _ = select.select(watched, [], [], 0.5)
        if fd in readable:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            os.write(stdout, data)
        if open_stdin and stdin in readable:
            data = os.read(stdin, 65536)
            if not data:
                open_stdin = False
                os.kill(pid, signal.SIGHUP)
            else:
                os.write(fd, data)
        finished, status = os.waitpid(pid, os.WNOHANG)
        if finished:
            return os.waitstatus_to_exitcode(status)
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


if __name__ == "__main__":
    sys.exit(main())
