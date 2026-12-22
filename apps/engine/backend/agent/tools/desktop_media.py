"""Windows media keys and Spotify links. Invoked only by the execution gateway."""
import ctypes
import os
import sys
from urllib.parse import quote

KEYS = {
    "desktop_toggle": 0xB3,
    "desktop_next": 0xB0,
    "desktop_previous": 0xB1,
    "desktop_volume_up": 0xAF,
    "desktop_volume_down": 0xAE,
}


def press_media_key(key):
    from ctypes import wintypes as w

    class Keyboard(ctypes.Structure):
        _fields_ = [("vk", w.WORD), ("scan", w.WORD), ("flags", w.DWORD),
                    ("time", w.DWORD), ("extra", ctypes.c_size_t)]

    class Mouse(ctypes.Structure):
        _fields_ = [("x", w.LONG), ("y", w.LONG), ("data", w.DWORD),
                    ("flags", w.DWORD), ("time", w.DWORD), ("extra", ctypes.c_size_t)]

    class Payload(ctypes.Union):
        _fields_ = [("keyboard", Keyboard), ("mouse", Mouse)]

    class Input(ctypes.Structure):
        _fields_ = [("type", w.DWORD), ("payload", Payload)]

    send = ctypes.WinDLL("user32", use_last_error=True).SendInput
    send.argtypes = [w.UINT, ctypes.POINTER(Input), ctypes.c_int]
    send.restype = w.UINT
    # INPUT_KEYBOARD, extended key down followed by extended key up.
    events = (Input * 2)(Input(1, Payload(Keyboard(key, 0, 1))),
                         Input(1, Payload(Keyboard(key, 0, 3))))
    if send(2, events, ctypes.sizeof(Input)) != 2:
        raise OSError("Windows could not send the media key.")


def desktop_control(action, query=None):
    if sys.platform != "win32":
        raise RuntimeError("Desktop media controls require Windows.")
    if action in KEYS:
        press_media_key(KEYS[action])
        return "media_key_sent"
    if action not in ("desktop_open", "desktop_search"):
        raise ValueError("Unknown desktop action")
    term = quote(query.strip(), safe="") if action == "desktop_search" else ""
    try:
        os.startfile("spotify:search:" + term if term else "spotify:")
    except OSError:
        os.startfile("https://open.spotify.com/" + ("search/" + term if term else ""))
    return "search_opened" if term else "spotify_opened"
