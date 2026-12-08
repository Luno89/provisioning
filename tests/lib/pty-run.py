import fcntl
import os
import pty
import signal
import struct
import sys
import termios

columns, rows = (int(part) for part in os.environ.pop("KOALA_PTY_SIZE", "120,40").split(","))
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
    os.execvp(sys.argv[1], sys.argv[1:])
for stop in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(stop, lambda number, frame: os.kill(pid, number))
while True:
    try:
        chunk = os.read(master, 65536)
    except InterruptedError:
        continue
    except OSError:
        break
    if not chunk:
        break
    os.write(1, chunk)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if os.waitstatus_to_exitcode(status) >= 0 else 128 - os.waitstatus_to_exitcode(status))
