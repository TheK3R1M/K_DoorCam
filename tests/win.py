"""Windows side of the proof (ctypes only). Every action first checks that it touches our own test windows.

  win.py game <logfile> <seconds>   full-screen borderless window that takes the focus, like a game; logs focus/keys
  win.py fg                         -> JSON of the foreground window
  win.py click <x> <y> <pid>        real mouse click, only if the window under the point belongs to <pid>; mouse goes back
  win.py key <pid>                  real key press 'k', only if the foreground window belongs to <pid>
  win.py grab <x> <y> <w> <h> <out> screen pixels (only used on areas covered by our own windows)
  win.py windows <pid>              -> JSON of the visible windows of a process
  win.py ours <exe>                 -> JSON of the visible windows that belong to exactly this program file
"""
import ctypes
import json
import os
import sys
import time
from ctypes import wintypes as W

u, k = ctypes.windll.user32, ctypes.windll.kernel32
k.OpenProcess.restype = W.HANDLE
ctypes.windll.shcore.SetProcessDpiAwareness(2)
u.WindowFromPoint.argtypes, u.WindowFromPoint.restype = [W.POINT], W.HWND
u.GetForegroundWindow.restype = W.HWND
u.GetAncestor.argtypes, u.GetAncestor.restype = [W.HWND, W.UINT], W.HWND
u.GetWindowLongW.argtypes = [W.HWND, ctypes.c_int]
for f in (u.GetWindowTextW, u.GetClassNameW):
    f.argtypes = [W.HWND, W.LPWSTR, ctypes.c_int]
u.GetWindowThreadProcessId.argtypes = [W.HWND, ctypes.POINTER(W.DWORD)]
u.SetForegroundWindow.argtypes = [W.HWND]


def info(h):
    if not h:
        return {"hwnd": 0, "pid": 0, "title": ""}
    p, t = W.DWORD(), ctypes.create_unicode_buffer(200)
    u.GetWindowThreadProcessId(h, ctypes.byref(p))
    u.GetWindowTextW(h, t, 200)
    ex = u.GetWindowLongW(h, -20) & 0xFFFFFFFF
    r = W.RECT()
    u.GetWindowRect(W.HWND(h), ctypes.byref(r))
    return {"hwnd": h, "pid": p.value, "title": t.value, "topmost": bool(ex & 8), "noactivate": bool(ex & 0x08000000),
            "rect": [r.left, r.top, r.right - r.left, r.bottom - r.top]}


def game(log, secs):
    import tkinter as tk
    t0, out = time.time(), []
    root = tk.Tk()
    root.title("Game (test)")
    root.overrideredirect(True)
    w, h = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f"{w}x{h}+0+0")
    c = tk.Canvas(root, bg="#1d3b2a", highlightthickness=0)
    c.pack(fill="both", expand=True)
    for i in range(12):
        v = 30 + i * 6
        c.create_rectangle(0, h * i / 12, w, h * (i + 1) / 12, fill=f"#{v // 2:02x}{v:02x}{v * 2 // 3:02x}", outline="")
    c.create_text(w * .3, h * .45, text="Tam ekran oyun\n(test penceresi)", fill="#dfeee4", font=("Segoe UI", 40, "bold"))

    def put(e):
        out.append({"t": round(time.time(), 3), "e": e, "pid": os.getpid()})
        with open(log, "w", encoding="utf-8") as f:
            json.dump(out, f)
    root.bind("<FocusIn>", lambda e: put("focus-in"))
    root.bind("<FocusOut>", lambda e: put("focus-out"))
    root.bind("<KeyPress>", lambda e: put("key " + e.keysym))

    def front():
        hw = u.GetAncestor(root.winfo_id(), 2)
        u.keybd_event(0x12, 0, 0, 0); u.keybd_event(0x12, 0, 2, 0)        # lets this process take the foreground
        u.SetForegroundWindow(hw); root.focus_force(); put("ready")
    root.after(300, front)
    root.after(int((float(secs) - (time.time() - t0)) * 1000), root.destroy)
    root.mainloop()


def main(a):
    if a[0] == "game":
        return game(a[1], a[2])
    if a[0] == "fg":
        return print(json.dumps(info(u.GetForegroundWindow())))
    if a[0] == "ours":
        res, want = [], os.path.normcase(os.path.abspath(a[1]))

        def cb2(h, _):
            if u.IsWindowVisible(W.HWND(h)):
                i = info(h)
                p = k.OpenProcess(0x1000, False, i["pid"])
                b, n = ctypes.create_unicode_buffer(600), W.DWORD(600)
                if p and k.QueryFullProcessImageNameW(W.HANDLE(p), 0, b, ctypes.byref(n)) and os.path.normcase(b.value) == want:
                    res.append(i)
                if p:
                    k.CloseHandle(W.HANDLE(p))
            return True
        u.EnumWindows(ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)(cb2), 0)
        return print(json.dumps(res))
    if a[0] == "windows":
        res = []

        def cb(h, _):
            i = info(h)
            if i["pid"] == int(a[1]) and u.IsWindowVisible(W.HWND(h)):
                res.append(i)
            return True
        u.EnumWindows(ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)(cb), 0)
        return print(json.dumps(res))
    if a[0] == "click":
        x, y, pid = map(int, a[1:4])
        own = info(u.GetAncestor(u.WindowFromPoint(W.POINT(x, y)), 2))
        if own["pid"] != pid:
            print(json.dumps({"ok": False, "under": own})); return
        old = W.POINT()
        u.GetCursorPos(ctypes.byref(old))
        u.SetCursorPos(x, y); time.sleep(.12)
        u.mouse_event(2, 0, 0, 0, 0); time.sleep(.05); u.mouse_event(4, 0, 0, 0, 0); time.sleep(.12)
        u.SetCursorPos(old.x, old.y)
        return print(json.dumps({"ok": True}))
    if a[0] == "key":
        fg = info(u.GetForegroundWindow())
        if fg["pid"] != int(a[1]):
            print(json.dumps({"ok": False, "fg": fg})); return
        u.keybd_event(0x4B, 0, 0, 0); u.keybd_event(0x4B, 0, 2, 0)
        return print(json.dumps({"ok": True}))
    if a[0] == "grab":
        from PIL import ImageGrab
        x, y, w, h = map(int, a[1:5])
        ImageGrab.grab((x, y, x + w, y + h), all_screens=True).save(a[5])
        return print(json.dumps({"ok": True}))
    sys.exit(__doc__)


main(sys.argv[1:])
