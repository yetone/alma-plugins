#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
PhanthyWork 桌面端 <-> ACP v1 stdio bridge for T3 Code (Windows UI Automation).

Why: Phanthy's cloud rejects non-desktop inference calls with
403 disabled_account, so T3 cannot drive `phanthy-codeo acp` directly.
This bridge instead drives the official PhanthyWork desktop client through
Windows UI Automation, exactly like a person using the input box:
  1. pick/create the workspace (空间) matching the session cwd,
  2. start a new task or reopen the task created for this ACP session,
  3. type the prompt into the input box and press 运行,
  4. wait until the reply is marked 已完成,
  5. read the reply as raw Markdown: click the reply's built-in "Copy reply"
     button and read the system clipboard (the app copies the original Markdown
     source), falling back to UIA text extraction when the clipboard is unavailable,
  6. stream the Markdown back as agent_message_chunk.

ACP methods: initialize, session/new, session/set_model, session/set_config_option,
session/prompt, session/cancel, session/close, session/delete.

Stdout is reserved for ACP JSON-RPC frames; diagnostics go to stderr.
"""

import ctypes
import ctypes.wintypes as wt
import json
import os
import subprocess
import sys
import threading
import time
import uuid

try:
    import comtypes
    import uiautomation as auto
except Exception as exc:  # pragma: no cover
    sys.stderr.write("[phanthy-ui-acp] uiautomation import failed: %s\n" % exc)
    raise

# ACP stdio is UTF-8 regardless of the Windows console code page.
try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_com_init_local = threading.local()


def ensure_com():
    """UI Automation needs COM initialized on every thread that calls it."""
    if getattr(_com_init_local, "ready", False):
        return
    try:
        comtypes.CoInitializeEx(comtypes.COINIT_APARTMENTTHREADED)
    except Exception:
        try:
            comtypes.CoInitialize()
        except Exception:
            pass
    _com_init_local.ready = True

PHANTHY_EXE = os.environ.get("PHANTHY_EXE", r"E:\PhanthyWork\PhanthyWork.exe")
POLL_SEC = float(os.environ.get("PHANTHY_UI_POLL_SEC", "1.5"))
MAX_TURN_SEC = float(os.environ.get("PHANTHY_UI_MAX_TURN_SEC", "1800"))
APP_START_TIMEOUT = float(os.environ.get("PHANTHY_UI_START_TIMEOUT", "90"))
UI_READY_TIMEOUT = float(os.environ.get("PHANTHY_UI_READY_TIMEOUT", "25"))
DEFAULT_MODEL = os.environ.get("PHANTHY_UI_MODEL", "Phai-A1")

user32 = ctypes.windll.user32
EnumWindowsProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)


def log(*args):
    try:
        sys.stderr.write("[phanthy-ui-acp] " + " ".join(str(a) for a in args) + "\n")
        sys.stderr.flush()
    except Exception:
        pass


# --------------------------------------------------------------------------
# Clipboard helpers (read raw Markdown copied by PhanthyWork's "Copy reply")
# --------------------------------------------------------------------------
CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

kernel32 = ctypes.windll.kernel32
user32.OpenClipboard.argtypes = [ctypes.c_void_p]
user32.OpenClipboard.restype = wt.BOOL
user32.CloseClipboard.restype = wt.BOOL
user32.EmptyClipboard.restype = wt.BOOL
user32.GetClipboardData.argtypes = [ctypes.c_uint]
user32.GetClipboardData.restype = ctypes.c_void_p
user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
user32.SetClipboardData.restype = ctypes.c_void_p
kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
kernel32.GlobalUnlock.restype = wt.BOOL
kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = ctypes.c_void_p


def _open_clipboard(retries=25, delay=0.04):
    for _ in range(retries):
        try:
            if user32.OpenClipboard(None):
                return True
        except Exception:
            pass
        time.sleep(delay)
    return False


def read_clipboard_text():
    """Return clipboard unicode text, or None when unavailable / non-text."""
    if not _open_clipboard():
        return None
    try:
        h = user32.GetClipboardData(CF_UNICODETEXT)
        if not h:
            return None
        ptr = kernel32.GlobalLock(ctypes.c_void_p(h))
        if not ptr:
            return None
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(ctypes.c_void_p(h))
    except Exception:
        return None
    finally:
        try:
            user32.CloseClipboard()
        except Exception:
            pass


def write_clipboard_text(text):
    """Put unicode text on the clipboard (best effort)."""
    data = (str(text) + "\0").encode("utf-16-le")
    if not _open_clipboard():
        return False
    try:
        user32.EmptyClipboard()
        h = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not h:
            return False
        ptr = kernel32.GlobalLock(ctypes.c_void_p(h))
        if not ptr:
            return False
        try:
            ctypes.memmove(ptr, data, len(data))
        finally:
            kernel32.GlobalUnlock(ctypes.c_void_p(h))
        if not user32.SetClipboardData(CF_UNICODETEXT, ctypes.c_void_p(h)):
            return False
        return True
    except Exception:
        return False
    finally:
        try:
            user32.CloseClipboard()
        except Exception:
            pass


# --------------------------------------------------------------------------
# Window / UIA helpers
# --------------------------------------------------------------------------

def _top_windows():
    wins = []

    def cb(hwnd, lparam):
        buf = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(hwnd, buf, 256)
        wins.append((hwnd, buf.value, bool(user32.IsWindowVisible(hwnd))))
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return wins


def find_phanthy_window():
    for hwnd, title, visible in _top_windows():
        if title == "PhanthyWork" and visible:
            return hwnd
    return None


def find_render_hwnd(top):
    children = []

    def ccb(hwnd, lparam):
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        children.append((hwnd, cls.value))
        return True

    user32.EnumChildWindows(top, EnumWindowsProc(ccb), 0)
    for hwnd, cls in children:
        if cls == "Chrome_RenderWidgetHostHWND":
            return hwnd
    return None


def find_dialog(title):
    """Visible native dialog (#32770) with the given title."""
    for hwnd, t, visible in _top_windows():
        if not visible:
            continue
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        if cls.value == "#32770" and t == title:
            return hwnd
    return None


def get_root():
    """Return (top_hwnd, render_ctrl) or (None, None)."""
    top = find_phanthy_window()
    if not top:
        return None, None
    render = find_render_hwnd(top)
    if not render:
        return top, None
    try:
        return top, auto.ControlFromHandle(render)
    except Exception:
        return top, None


def walk(root, pred=None, max_depth=18, limit=3000):
    out = []

    def w(c, d):
        if d > max_depth or len(out) >= limit:
            return
        try:
            if pred is None or pred(c):
                out.append(c)
            for ch in c.GetChildren():
                w(ch, d + 1)
        except Exception:
            pass

    w(root, 0)
    return out


def name_of(c):
    try:
        return c.Name or ""
    except Exception:
        return ""


def find_button(root, exact=None, startswith=None, contains=None, limit=18):
    def pred(c):
        try:
            if c.ControlTypeName != "ButtonControl":
                return False
            n = c.Name or ""
            if exact is not None:
                return n == exact
            if startswith is not None:
                return n.startswith(startswith)
            if contains is not None:
                return contains in n
            return False
        except Exception:
            return False

    found = walk(root, pred, 18, 5000)
    return found


def is_running(ctrl):
    """True while the desktop client is still generating."""
    nodes = walk(ctrl, lambda c: c.ControlTypeName in ("ButtonControl", "TextControl") and bool(c.Name), 18, 1200)
    for n in nodes:
        try:
            nm = n.Name or ""
            if n.ControlTypeName == "ButtonControl" and nm == "停止":
                return True
            if "等待模型响应" in nm or "停止生成" in nm or "正在等待回复" in nm or "请稍候" in nm:
                return True
        except Exception:
            pass
    return False


def done_buttons(ctrl):
    return find_button(ctrl, startswith="已完成")


def sidebar_conversations(ctrl):
    """Return list of (title, full_name, button_ctrl) for sidebar tasks."""
    result = []
    for container in walk(ctrl, lambda c: c.ControlTypeName == "GroupControl", 18, 3000):
        try:
            kids = container.GetChildren()
        except Exception:
            continue
        names = []
        conv = None
        has_delete = False
        for k in kids:
            try:
                if k.ControlTypeName == "ButtonControl" and (k.Name or "") == "删除会话":
                    has_delete = True
                elif k.ControlTypeName == "ButtonControl":
                    conv = k
                names.append(name_of(k))
            except Exception:
                pass
        if has_delete and conv is not None:
            full = name_of(conv)
            title = ""
            try:
                for sub in conv.GetChildren():
                    if sub.ControlTypeName == "TextControl" and (sub.Name or "").strip():
                        title = (sub.Name or "").strip()
                        break
            except Exception:
                pass
            if not title:
                title = full.rsplit(" ", 1)[0]
            result.append((title, full, conv))
    return result


def prompt_edit(ctrl):
    edits = walk(ctrl, lambda c: c.ControlTypeName == "EditControl", 18, 600)
    for e in edits:
        nm = name_of(e)
        if "任何想法" in nm or "回车" in nm or "Ctrl/Cmd+Enter" in nm:
            return e
    return None


# --------------------------------------------------------------------------
# UI operations
# --------------------------------------------------------------------------

class UiError(Exception):
    pass


def ensure_app():
    """Make sure PhanthyWork is running and its WebView UIA tree is readable."""
    top = find_phanthy_window()
    if not top:
        if not os.path.exists(PHANTHY_EXE):
            raise UiError("未找到 PhanthyWork 桌面端：%s" % PHANTHY_EXE)
        log("PhanthyWork 未运行，正在启动:", PHANTHY_EXE)
        try:
            flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            subprocess.Popen([PHANTHY_EXE], close_fds=True, creationflags=flags)
        except Exception as exc:
            raise UiError("启动 PhanthyWork 失败: %s" % exc)
        deadline = time.time() + APP_START_TIMEOUT
        while time.time() < deadline:
            time.sleep(1.5)
            top = find_phanthy_window()
            if top:
                break
        if not top:
            raise UiError("等待 PhanthyWork 窗口超时（%ds），请手动打开桌面端并登录。" % int(APP_START_TIMEOUT))

    deadline = time.time() + UI_READY_TIMEOUT
    while time.time() < deadline:
        top, ctrl = get_root()
        if ctrl is not None:
            btns = find_button(ctrl, exact="新建任务")
            if btns:
                return top, ctrl
        time.sleep(1.0)
    raise UiError("PhanthyWork 界面尚未就绪（UIA 树为空或仍在加载），请确认桌面端已打开并登录。")


def ensure_workspace(name, cwd):
    """Ensure a sidebar workspace (空间) exists for cwd; return True if found/created."""
    top, ctrl = get_root()
    if ctrl is None:
        return False
    if find_button(ctrl, exact="在 %s 中新建任务" % name) or find_button(ctrl, exact="折叠 %s" % name):
        return True
    log("未找到空间 %s，尝试通过界面添加工作目录: %s" % (name, cwd))
    # 1. Go to new task page
    btn = find_button(ctrl, exact="新建任务")
    if btn:
        click_button(btn[0], top)
        time.sleep(1.5)
    top, ctrl = get_root()
    if ctrl is None:
        return False
    # 2. Open project picker
    picker = find_button(ctrl, contains="选择项目")
    if not picker:
        log("找不到「选择项目...」按钮，无法添加空间")
        return False
    click_button(picker[0], top)
    time.sleep(1.2)
    top, ctrl = get_root()
    if ctrl is None:
        return False
    # 3. Click 打开本地文件夹
    open_local = find_button(ctrl, contains="打开本地文件夹")
    if not open_local:
        log("找不到「打开本地文件夹」按钮")
        return False
    click_button(open_local[0], top)
    # 4. Native folder dialog
    dlg_hwnd = None
    deadline = time.time() + 12
    while time.time() < deadline:
        dlg_hwnd = find_dialog("选择项目文件夹")
        if dlg_hwnd:
            break
        time.sleep(0.5)
    if not dlg_hwnd:
        log("未等到原生文件夹选择对话框")
        return False
    dlg = auto.ControlFromHandle(dlg_hwnd)
    edits = walk(dlg, lambda c: c.ControlTypeName == "EditControl" and getattr(c, "AutomationId", "") == "1152", 8, 50)
    if not edits:
        edits = walk(dlg, lambda c: c.ControlTypeName == "EditControl", 8, 50)
    if not edits:
        log("文件夹对话框中未找到路径输入框")
        return False
    try:
        edits[0].GetValuePattern().SetValue(cwd)
    except Exception as exc:
        log("写入文件夹路径失败:", exc)
        return False
    time.sleep(0.5)
    choose = walk(dlg, lambda c: c.ControlTypeName == "ButtonControl" and (c.Name or "") == "选择文件夹", 8, 20)
    if not choose:
        log("文件夹对话框中未找到「选择文件夹」按钮")
        return False
    try:
        choose[0].GetInvokePattern().Invoke()
    except Exception:
        try:
            choose[0].Click(simulateMove=True)
        except Exception as exc:
            log("点击「选择文件夹」失败:", exc)
            return False
    time.sleep(2.5)
    # Dismiss any message box (e.g. invalid folder name)
    for hwnd, title, visible in _top_windows():
        if not visible:
            continue
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        if cls.value == "#32770" and title != "选择项目文件夹":
            try:
                d = auto.ControlFromHandle(hwnd)
                okb = walk(d, lambda c: c.ControlTypeName == "ButtonControl" and (c.Name or "") == "确定", 6, 10)
                if okb:
                    okb[0].GetInvokePattern().Invoke()
            except Exception:
                pass
    top, ctrl = get_root()
    if ctrl is None:
        return False
    ok = bool(find_button(ctrl, exact="在 %s 中新建任务" % name) or find_button(ctrl, exact="折叠 %s" % name))
    log("添加空间结果:", name, ok)
    return ok


def click_button(btn, top=None):
    """Best-effort click that never raises; returns True if some click was attempted."""
    try:
        btn.GetInvokePattern().Invoke()
        return True
    except Exception:
        pass
    try:
        if top:
            auto.SetForegroundWindow(top)
            time.sleep(0.25)
    except Exception:
        pass
    try:
        btn.Click(simulateMove=True)
        return True
    except Exception:
        pass
    try:
        btn.Click()
        return True
    except Exception:
        pass
    # Last resort: click the center of the element with the raw mouse API.
    try:
        r = btn.BoundingRectangle
        cx, cy = (r.left + r.right) // 2, (r.top + r.bottom) // 2
        try:
            auto.Click(cx, cy)
        except Exception:
            auto.SetCursorPos(cx, cy)
            auto.MouseDown()
            auto.MouseUp()
        return True
    except Exception as exc:
        log("click_button failed:", exc)
        return False


def open_new_task_in_workspace(name, cwd):
    """Navigate to a fresh task page inside workspace `name`. Returns True on success."""
    for attempt in range(2):
        top, ctrl = get_root()
        if ctrl is None:
            time.sleep(1.0)
            continue
        btns = find_button(ctrl, exact="在 %s 中新建任务" % name)
        if not btns:
            if ensure_workspace(name, cwd):
                top, ctrl = get_root()
                if ctrl is None:
                    continue
                btns = find_button(ctrl, exact="在 %s 中新建任务" % name)
        if not btns:
            # maybe sidebar is collapsed; try 新建任务 (no workspace)
            log("找不到「在 %s 中新建任务」按钮" % name)
            return False
        click_button(btns[0], top)
        # wait for prompt edit box
        deadline = time.time() + 10
        while time.time() < deadline:
            time.sleep(0.8)
            top, ctrl = get_root()
            if ctrl is None:
                continue
            if prompt_edit(ctrl):
                return True
    return False


def open_new_blank_task():
    """Navigate to the generic 新建任务 page (no workspace)."""
    top, ctrl = get_root()
    if ctrl is None:
        return False
    btns = find_button(ctrl, exact="新建任务")
    if not btns:
        return False
    click_button(btns[0], top)
    deadline = time.time() + 10
    while time.time() < deadline:
        time.sleep(0.8)
        top, ctrl = get_root()
        if ctrl is not None and prompt_edit(ctrl):
            return True
    return False


def open_conversation_by_title(title):
    """Click the sidebar task whose title matches; return True when loaded."""
    top, ctrl = get_root()
    if ctrl is None:
        return False
    for t, full, btn in sidebar_conversations(ctrl):
        if t == title or full.startswith(title + " "):
            click_button(btn, top)
            time.sleep(1.5)
            top, ctrl = get_root()
            if ctrl is not None and prompt_edit(ctrl):
                # verify header title if possible
                return True
            return False
    return False


def find_run_button(ctrl):
    btns = find_button(ctrl, exact="运行")
    if not btns:
        btns = find_button(ctrl, exact="停止")
    return btns[0] if btns else None


def extract_reply(ctrl, done_btn, min_y=0):
    """Collect reply text controls that appear after `done_btn` and before `Copy reply`."""
    flat = walk(ctrl, None, 20, 6000)
    try:
        done_idx = flat.index(done_btn)
    except ValueError:
        done_idx = -1
        # fallback: find last done button object by equality of runtime id/name/rect
        try:
            done_name = done_btn.Name
            done_rect = done_btn.BoundingRectangle
            for i, c in enumerate(flat):
                if c.ControlTypeName == "ButtonControl" and (c.Name or "") == done_name and c.BoundingRectangle.top == done_rect.top:
                    done_idx = i
                    done_btn = c
                    break
        except Exception:
            pass
    if done_idx < 0:
        return ""
    # Descendants of the done button ("已完成", "17 秒") must be skipped.
    # comtypes wrappers are recreated on each traversal, so match by geometry instead of id().
    try:
        dr = done_btn.BoundingRectangle
        done_rect = (dr.left, dr.top, dr.right, dr.bottom)
    except Exception:
        done_rect = None

    def inside_done(c):
        if done_rect is None:
            return False
        try:
            r = c.BoundingRectangle
            return (r.left >= done_rect[0] - 2 and r.right <= done_rect[2] + 2
                    and r.top >= done_rect[1] - 2 and r.bottom <= done_rect[3] + 2)
        except Exception:
            return False

    lines = []  # list of (top, text)
    for c in flat[done_idx + 1:]:
        try:
            if inside_done(c):
                continue
            if c.ControlTypeName == "ButtonControl":
                nm = c.Name or ""
                if nm in ("Copy reply", "Fork 一个新对话", "满意", "不满意"):
                    break
            if c.ControlTypeName == "TextControl":
                nm = (c.Name or "").strip()
                if not nm:
                    continue
                r = c.BoundingRectangle
                if r.bottom <= 0 or r.right <= r.left:
                    continue
                if r.top < min_y:
                    continue
                lines.append((r.top, nm))
        except Exception:
            continue
    if not lines:
        return ""
    # merge same-line fragments
    out = []
    last_top = None
    for top, text in lines:
        if last_top is not None and abs(top - last_top) <= 4:
            out[-1] += text
        else:
            out.append(text)
            last_top = top
    return "\n".join(out).strip()


def copy_reply_markdown(ctrl, top=None):
    """Read the reply's original Markdown via the built-in "Copy reply" button.

    PhanthyWork renders assistant_text as Markdown (DOM -> HTML) and its
    "Copy reply" action writes the raw Markdown source (message.content) to the
    system clipboard. Clicking it and reading the clipboard therefore preserves
    headings / bold / lists / fenced code blocks / tables exactly, unlike the
    flattened UIA TextControl names. Returns "" when unavailable so the caller
    can fall back to extract_reply().
    """
    try:
        btns = find_button(ctrl, exact="Copy reply")
    except Exception:
        btns = []
    if not btns:
        return ""
    # The newest reply's action bar is the lowest one on screen.
    best = None
    best_top = -1
    for b in btns:
        try:
            r = b.BoundingRectangle
            if r.right <= r.left or r.bottom <= r.top:
                continue
            if r.top > best_top:
                best, best_top = b, r.top
        except Exception:
            continue
    if best is None:
        return ""
    old = read_clipboard_text()
    if not click_button(best, top):
        return ""
    deadline = time.time() + 3.0
    text = ""
    while time.time() < deadline:
        time.sleep(0.12)
        cur = read_clipboard_text()
        if cur is not None and cur.strip():
            if old is None or cur != old:
                text = cur
                break
    # Restore the user's previous clipboard text (best effort, text only).
    if text and old is not None and old != text:
        try:
            write_clipboard_text(old)
        except Exception:
            pass
    return text.strip("\n") if text else ""


def send_and_wait(session, text):
    """Drive the desktop UI: set prompt, press 运行, wait for completion, return reply text."""
    with ui_lock:
        top, ctrl = ensure_app()
        cwd = session["cwd"]
        name = os.path.basename(cwd.rstrip("\\/")) or cwd
        opened = False
        if session.get("ui_title"):
            opened = open_conversation_by_title(session["ui_title"])
            if not opened:
                log("恢复会话失败（标题 %r 未找到），将新建任务" % session["ui_title"])
                session["ui_title"] = None
        if not opened:
            if not open_new_task_in_workspace(name, cwd):
                log("无法进入空间 %s 的新任务页，回退到通用新建任务页（工作目录写入提示词）" % name)
                if not open_new_blank_task():
                    raise UiError("无法打开 PhanthyWork 新建任务页面")
                session["used_workspace"] = False
            else:
                session["used_workspace"] = True

        top, ctrl = get_root()
        if ctrl is None:
            raise UiError("PhanthyWork 界面不可用")
        edit = prompt_edit(ctrl)
        if edit is None:
            raise UiError("找不到 PhanthyWork 输入框")

        prompt_text = text
        if not session.get("used_workspace", True):
            prompt_text = text + "\n\n---\n[当前工作目录] 请以下列目录作为当前工作目录：%s" % cwd

        # baseline markers
        done_before = len(done_buttons(ctrl))
        conv_before = set(t for t, _, _ in sidebar_conversations(ctrl))

        try:
            vp = edit.GetValuePattern()
            vp.SetValue(prompt_text)
        except Exception as exc:
            raise UiError("写入输入框失败: %s" % exc)
        time.sleep(0.4)
        try:
            cur = vp.Value
            if cur != prompt_text:
                # try again
                vp.SetValue(prompt_text)
                time.sleep(0.3)
        except Exception:
            pass

        # bring to foreground and press 运行
        try:
            auto.SetForegroundWindow(top)
        except Exception:
            pass
        time.sleep(0.3)
        top, ctrl = get_root()
        run_btn = find_run_button(ctrl) if ctrl is not None else None
        if run_btn is None:
            raise UiError("找不到「运行」按钮")
        try:
            run_btn.Click(simulateMove=True)
        except Exception as exc:
            raise UiError("点击「运行」失败: %s" % exc)
        log("已提交任务，等待 PhanthyWork 回复…")

        # wait for running to start (best effort)
        start = time.time()
        saw_running = False
        stable = 0
        last_done_btn = None
        repair_tried = False
        service_error = False
        while time.time() - start < MAX_TURN_SEC:
            if session.get("cancelled"):
                break
            time.sleep(POLL_SEC)
            try:
                top, ctrl = get_root()
                if ctrl is None:
                    continue
                running = is_running(ctrl)
                if running:
                    saw_running = True
                    stable = 0
                    continue
                # local backend down? (e.g. "本地服务暂未恢复" / "会话列表加载失败" / "Failed to fetch")
                try:
                    all_names = [name_of(c) for c in walk(ctrl, lambda c: c.ControlTypeName == "TextControl", 18, 1500)]
                    svc_down = any(("本地服务暂未恢复" in n) or ("会话列表加载失败" in n) or ("Failed to fetch" in n) for n in all_names)
                except Exception:
                    svc_down = False
                if svc_down:
                    if not repair_tried:
                        repair_tried = True
                        log("检测到 PhanthyWork 本地服务异常，尝试点击「立即修复并重试」")
                        fix_btns = find_button(ctrl, contains="立即修复")
                        if fix_btns:
                            click_button(fix_btns[0], top)
                        time.sleep(4)
                        continue
                    service_error = True
                    break
                dbs = done_buttons(ctrl)
                if len(dbs) > done_before:
                    last_done_btn = dbs[-1]
                    # if it never showed running (very fast reply), wait one more cycle for text to settle
                    stable += 1
                    if stable >= 2:
                        break
                else:
                    # maybe an error message appeared without 已完成; allow a short grace period
                    if saw_running and time.time() - start > 8:
                        stable += 1
                        if stable >= 6:
                            break
                    else:
                        stable = 0
            except Exception as exc:
                log("轮询界面出错:", exc)

        if service_error:
            raise UiError("PhanthyWork 本地服务未恢复（会话列表加载失败）。请重启 PhanthyWork 桌面端并确认已登录后重试。")

        # cancelled?
        if session.get("cancelled"):
            try:
                top, ctrl = get_root()
                if ctrl is not None:
                    stop_btns = find_button(ctrl, exact="停止")
                    if stop_btns:
                        click_button(stop_btns[0], top)
            except Exception:
                pass
            session["cancelled"] = False
            return "", "cancelled"

        top, ctrl = get_root()
        if ctrl is None:
            raise UiError("回复完成后界面不可用")
        dbs = done_buttons(ctrl)
        if len(dbs) > done_before:
            last_done_btn = dbs[-1]
        reply = ""
        if last_done_btn is not None:
            # Prefer the raw Markdown from "Copy reply" (keeps headings / bold /
            # lists / code fences / tables); fall back to flattened UIA text.
            try:
                reply = copy_reply_markdown(ctrl, top)
                if reply:
                    log("已通过 Copy reply 获取 Markdown 回执（%d 字符）" % len(reply))
            except Exception as exc:
                log("Copy reply 读取 Markdown 失败，回退 UIA 文本:", exc)
            if not reply:
                reply = extract_reply(ctrl, last_done_btn)
        if not reply:
            # last resort: scan texts for error notices
            texts = [name_of(c) for c in walk(ctrl, lambda c: c.ControlTypeName == "TextControl", 18, 1500)]
            for kw in ("发送失败", "生成失败", "请求失败", "网络异常", "网络错误", "余额不足", "积分不足", "账户", "异常"):
                hit = [t for t in texts if kw in t]
                if hit:
                    reply = "\n".join(dict.fromkeys(hit))
                    break
        if not reply:
            if time.time() - start >= MAX_TURN_SEC:
                reply = "[PhanthyWork 桌面端超时] 超过 %d 秒仍未完成回复。" % int(MAX_TURN_SEC)
            else:
                reply = "[PhanthyWork 桌面端] 已完成但未读取到回复文本，请在桌面端查看。"

        # remember the created conversation title for resume
        if not session.get("ui_title"):
            try:
                convs = sidebar_conversations(ctrl)
                new_ones = [t for t, _, _ in convs if t not in conv_before]
                if new_ones:
                    session["ui_title"] = new_ones[-1]
                elif convs:
                    session["ui_title"] = convs[-1][0]
            except Exception:
                pass
        return reply, "end_turn"


# --------------------------------------------------------------------------
# ACP stdio plumbing
# --------------------------------------------------------------------------

ui_lock = threading.Lock()
write_lock = threading.Lock()
sessions = {}  # sessionId -> {id, cwd, modelId, ui_title, used_workspace, cancelled}

AVAILABLE_MODELS = [
    {"modelId": DEFAULT_MODEL, "name": DEFAULT_MODEL, "description": "PhanthyWork 桌面端模型（当前 0 积分）"},
]


def write_msg(obj):
    data = json.dumps(obj, ensure_ascii=False)
    with write_lock:
        sys.stdout.write(data + "\n")
        sys.stdout.flush()


def reply(rid, result):
    write_msg({"jsonrpc": "2.0", "id": rid, "result": result})


def reply_error(rid, code, message, data=None):
    err = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    write_msg({"jsonrpc": "2.0", "id": rid, "error": err})


def send_text_chunk(session_id, text):
    if not text:
        return
    write_msg({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": session_id,
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text},
            },
        },
    })


def extract_prompt_text(prompt):
    if isinstance(prompt, str):
        return prompt
    if not isinstance(prompt, list):
        return str(prompt or "")
    parts = []
    for b in prompt:
        if not isinstance(b, dict):
            continue
        if b.get("type") == "text" and isinstance(b.get("text"), str):
            parts.append(b["text"])
        elif b.get("type") == "resource" and isinstance(b.get("resource"), dict) and b["resource"].get("text"):
            parts.append(b["resource"]["text"])
    return "\n\n".join(parts).strip()


def handle_request(msg):
    ensure_com()
    rid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    try:
        if method == "initialize":
            reply(rid, {
                "protocolVersion": 1,
                "agentInfo": {"name": "PhanthyWork 桌面端桥 (Phanthy UI)", "version": "1.0.0"},
                "agentCapabilities": {
                    "loadSession": False,
                    "promptCapabilities": {"text": True, "image": False, "audio": False, "embeddedContext": True},
                    "mcpCapabilities": {"http": False, "sse": False},
                },
                "authMethods": [],
            })
            return

        if method == "session/new":
            cwd = params.get("cwd") or os.getcwd()
            model_id = params.get("modelId") or DEFAULT_MODEL
            sid = "phanthy-ui-" + str(uuid.uuid4())
            sessions[sid] = {
                "id": sid,
                "cwd": os.path.abspath(cwd),
                "modelId": model_id,
                "ui_title": None,
                "used_workspace": True,
                "cancelled": False,
            }
            reply(rid, {
                "sessionId": sid,
                "models": {"currentModelId": model_id, "availableModels": AVAILABLE_MODELS},
            })
            return

        if method in ("session/set_model", "session/setModel"):
            s = sessions.get(params.get("sessionId"))
            if not s:
                reply_error(rid, -32602, "Unknown sessionId")
                return
            s["modelId"] = params.get("modelId") or DEFAULT_MODEL
            reply(rid, {})
            return

        if method == "session/set_config_option":
            s = sessions.get(params.get("sessionId"))
            cfg_id = params.get("configId") or params.get("config_id")
            if s and cfg_id == "model":
                s["modelId"] = params.get("value") or DEFAULT_MODEL
            reply(rid, {})
            return

        if method == "session/prompt":
            s = sessions.get(params.get("sessionId"))
            if not s:
                reply_error(rid, -32602, "Unknown sessionId")
                return
            text = extract_prompt_text(params.get("prompt"))
            if not text:
                reply_error(rid, -32602, "Empty prompt")
                return
            s["cancelled"] = False
            try:
                reply_text, stop_reason = send_and_wait(s, text)
            except UiError as exc:
                send_text_chunk(s["id"], "[PhanthyWork 桌面端错误] %s\n" % exc)
                reply(rid, {"stopReason": "end_turn"})
                return
            except Exception as exc:
                log("session/prompt 异常:", repr(exc))
                send_text_chunk(s["id"], "[PhanthyWork 桌面端错误] %s\n" % exc)
                reply(rid, {"stopReason": "end_turn"})
                return
            if reply_text:
                send_text_chunk(s["id"], reply_text)
            reply(rid, {"stopReason": stop_reason})
            return

        if method in ("session/close", "session/delete"):
            sid = params.get("sessionId")
            s = sessions.pop(sid, None)
            if s:
                s["cancelled"] = True
            reply(rid, {})
            return

        if method == "session/load":
            reply_error(rid, -32601, "session/load is not supported by the PhanthyWork UI bridge")
            return

        reply_error(rid, -32601, "Method not found: %s" % method)
    except Exception as exc:
        log("请求处理异常:", method, repr(exc))
        try:
            reply_error(rid, -32603, str(exc))
        except Exception:
            pass


def handle_line(line):
    line = line.strip()
    if not line:
        return
    try:
        msg = json.loads(line)
    except Exception:
        return
    method = msg.get("method")
    if method in ("session/cancel", "$/cancel_request"):
        s = sessions.get((msg.get("params") or {}).get("sessionId"))
        if s:
            s["cancelled"] = True
            try:
                top, ctrl = get_root()
                if ctrl is not None:
                    stop_btns = find_button(ctrl, exact="停止")
                    if stop_btns:
                        click_button(stop_btns[0], top)
            except Exception:
                pass
        return
    if msg.get("id") is not None and method:
        # quick methods inline, slow ones in worker thread
        if method in ("initialize", "session/new", "session/set_model", "session/setModel", "session/set_config_option", "session/close", "session/delete", "session/load"):
            handle_request(msg)
        else:
            t = threading.Thread(target=handle_request, args=(msg,), daemon=True)
            t.start()


def main():
    log("bridge started; python=", sys.executable)
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    while True:
        try:
            line = sys.stdin.readline()
        except Exception as exc:
            log("stdin read error:", repr(exc))
            break
        if not line:
            break
        try:
            handle_line(line)
        except Exception as exc:
            log("stdin loop error:", repr(exc))
    log("stdin closed; exiting")
    os._exit(0)


if __name__ == "__main__":
    main()
