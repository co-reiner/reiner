"""Lines from stdin without ever leaving a read pending on Windows.

On Windows, while one thread is blocked in a read on the stdin pipe, Windows' own checks of the
standard handles in other threads wait behind it: loading a C extension or DLL (numpy, PyTorch)
calls them, so the main thread hangs until the next line arrives, which may be never. On
Windows this reader asks the pipe how many bytes are waiting (``PeekNamedPipe``) and reads only
those, sleeping briefly when there are none, so no read is ever left pending. Elsewhere it reads
lines as usual.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import os
import sys
import time
from typing import BinaryIO, Iterator

POLL_SECONDS = 0.05


def _windows_lines(stream: BinaryIO) -> Iterator[bytes]:
    import ctypes
    import msvcrt
    from ctypes import wintypes

    fd = stream.fileno()
    handle = msvcrt.get_osfhandle(fd)
    peek = ctypes.windll.kernel32.PeekNamedPipe
    peek.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.c_void_p,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    peek.restype = wintypes.BOOL
    pending = b""
    available = wintypes.DWORD(0)
    while True:
        if not peek(handle, None, 0, None, ctypes.byref(available), None):
            break  # the writer closed the pipe (or stdin is not a pipe any more)
        if available.value == 0:
            time.sleep(POLL_SECONDS)
            continue
        chunk = os.read(fd, available.value)
        if not chunk:
            break
        pending += chunk
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            yield line + b"\n"
    if pending:
        yield pending


def _is_pipe(stream: BinaryIO) -> bool:
    try:
        import msvcrt
        import ctypes

        handle = msvcrt.get_osfhandle(stream.fileno())
        FILE_TYPE_PIPE = 3
        return ctypes.windll.kernel32.GetFileType(handle) == FILE_TYPE_PIPE
    except Exception:
        return False


def stdin_lines(stream: BinaryIO | None = None) -> Iterator[bytes]:
    """Each line of stdin as bytes, ending at end of input."""
    stream = stream or sys.stdin.buffer
    if sys.platform == "win32" and _is_pipe(stream):
        yield from _windows_lines(stream)
    else:
        yield from stream
