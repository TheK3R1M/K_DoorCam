"""Windows side of the screen-share proof. Pixels are compared in memory only; nothing of the screen is stored.

  share.py watch <pid> <seconds>  polls all windows of the app: every visible one must be excluded from capture (0x11)
  share.py probe <x> <y> <w> <h>  prints a small brightness grid of that screen area, taken like a normal screenshot
"""
import ctypes
import json
import sys
import time
from ctypes import wintypes as W

from PIL import ImageGrab

u = ctypes.windll.user32
ctypes.windll.shcore.SetProcessDpiAwareness(2)
PROC = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

if sys.argv[1] == "watch":
    pid, end = int(sys.argv[2]), time.time() + float(sys.argv[3])
    res = {"samples": 0, "open_samples": 0, "titles": [], "open": []}

    def cb(h, _):
        p, a, r = W.DWORD(), W.DWORD(), W.RECT()
        u.GetWindowThreadProcessId(W.HWND(h), ctypes.byref(p))
        if p.value == pid and u.IsWindowVisible(W.HWND(h)):
            u.GetWindowRect(W.HWND(h), ctypes.byref(r))
            if r.right - r.left > 60 and r.bottom - r.top > 60:
                alpha, flags = ctypes.c_ubyte(255), W.DWORD()
                if u.GetLayeredWindowAttributes(W.HWND(h), None, ctypes.byref(alpha), ctypes.byref(flags)) and flags.value & 2 and not alpha.value:
                    return True                        # fully see-through: nothing to capture
                u.GetWindowDisplayAffinity(W.HWND(h), ctypes.byref(a))
                t = ctypes.create_unicode_buffer(100)
                u.GetWindowTextW(W.HWND(h), t, 100)
                res["samples"] += 1
                res["open_samples"] += a.value != 0x11
                if a.value != 0x11:
                    res["open"].append([t.value, a.value, round((time.time() - end) * 1000)])
                if t.value not in res["titles"]:
                    res["titles"].append(t.value)
        return True
    fn = PROC(cb)
    while time.time() < end:
        u.EnumWindows(fn, 0)
        time.sleep(.001)
    print(json.dumps(res))
else:
    x, y, w, h = map(int, sys.argv[2:6])
    im = ImageGrab.grab((x, y, x + w, y + h), all_screens=True).convert("L").resize((24, 14))
    print(json.dumps(list(im.getdata())))
