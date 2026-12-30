#!/usr/bin/env python3
"""Alma Bot Room 停滞巡检（零 LLM Token）：
由 OhMyAlma 主插件每 2 分钟 spawn 一次，仅当「有未完成任务 + 依赖已就绪 + 所有 lane 均未在生成 + 静默 >= 12 分钟」
时才在房间发一条唤醒 @alma 协调处理的消息。带 30 分钟冷却与 2 次熔断 + 桌面通知。
绝不打开或写入 chat_threads.db；lane id 列表用 sqlite3 独立进程 URI mode=ro 只读获取并缓存。

所有环境相关信息都通过环境变量注入（仓库内不出现本机路径 / 房间 ID）：
  WATCHDOG_SCOPE_ROOTS   ':' 分隔的绝对路径列表；为空时不做 scope 过滤并打 warn
  WATCHDOG_ROOM_IDS      逗号分隔的目标房间 ID；为空时遍历 /api/rooms 的全部群聊房间
  WATCHDOG_ALMA_API      Alma API base URL（默认 http://localhost:23001/api）
  WATCHDOG_NATIVE_LOG    宿主 native.log 路径（默认 macOS 路径；非 macOS 跳过）
  WATCHDOG_ALMA_DB       chat_threads.db 路径（默认 macOS 路径）
  WATCHDOG_SILENCE_SEC / WATCHDOG_COOLDOWN_SEC / WATCHDOG_MAX_WAKES  巡检阈值
stdout 收尾输出一行机器可读结果（由主插件解析写入快照 targetRooms）：
  WATCHDOG_RESULT {"rooms":{"mode":"all","count":1,"targets":[...],"skipped":[...]}}
"""
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

HOME = os.path.expanduser("~")
STATE_PATH = os.path.join(HOME, ".config", "alma", "room-watchdog-state.json")
LOG_PATH = os.path.join(HOME, ".config", "alma", "logs", "room-watchdog.log")
DB_PATH = os.environ.get("WATCHDOG_ALMA_DB") or os.path.join(
    HOME, "Library", "Application Support", "alma", "chat_threads.db"
)
API = (os.environ.get("WATCHDOG_ALMA_API") or "http://localhost:23001/api").rstrip("/")
ALMA_BIN = shutil.which("alma") or os.path.join(HOME, ".local", "bin", "alma")

SILENCE_SEC = int(os.environ.get("WATCHDOG_SILENCE_SEC", str(12 * 60)))
COOLDOWN_SEC = int(os.environ.get("WATCHDOG_COOLDOWN_SEC", str(30 * 60)))
MAX_WAKES = int(os.environ.get("WATCHDOG_MAX_WAKES", "2"))

ROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
ROOM_IDS = [x.strip() for x in os.environ.get("WATCHDOG_ROOM_IDS", "").split(",") if x.strip()]
SCOPE_ROOTS = [
    os.path.abspath(x.strip())
    for x in os.environ.get("WATCHDOG_SCOPE_ROOTS", "").split(":")
    if x.strip()
]

_scope_warned = False


def log(msg):
    line = f"{datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')} {msg}\n"
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(line)
    if str(msg).startswith("warn:"):
        print(msg, file=sys.stderr)


def api_get(path):
    with urllib.request.urlopen(API + path, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


def clean_env():
    env = dict(os.environ)
    for k in ("ALMA_BOT_ID", "ALMA_THREAD_ID", "ALMA_TOOL_CALL_ID", "ALMA_TURN_TOKEN"):
        env.pop(k, None)
    return env


def notify(title, body):
    try:
        subprocess.run(
            ["osascript", "-e", f'display notification {json.dumps(body)} with title {json.dumps(title)}'],
            timeout=10, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except Exception:
        pass


def parse_ts(s):
    if not s:
        return 0.0
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def load_state():
    try:
        return json.load(open(STATE_PATH, encoding="utf-8"))
    except Exception:
        return {}


def save_state(st):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)


def _native_log_path():
    env = os.environ.get("WATCHDOG_NATIVE_LOG")
    if env is not None:
        return env
    if sys.platform != "darwin":
        return ""
    return os.path.join(HOME, "Library", "Application Support", "alma", "logs", "native.log")


def _is_group_room(r):
    """群聊白名单：mode=group 且成员 >= 2；未知 mode 默认跳过，宁可不巡也不误巡私聊。"""
    return r.get("mode") == "group" and len(r.get("members") or []) >= 2


def _warn_scope_once():
    global _scope_warned
    if SCOPE_ROOTS or _scope_warned:
        return
    _scope_warned = True
    log("warn: WATCHDOG_SCOPE_ROOTS is empty, scope filter disabled")


def _in_room_scope(cwd):
    """只跟踪 WATCHDOG_SCOPE_ROOTS 下的 herdr 会话；为空时不过滤（退回旧行为）。"""
    if not SCOPE_ROOTS:
        return True
    if not cwd:
        return False
    cwd = str(cwd).rstrip("/")
    return any(cwd == r or cwd.startswith(r + "/") for r in SCOPE_ROOTS)


def get_lane_ids(room_id, st):
    """每次现查 sqlite：房间会给过长的 lane 换代（新 thread id），缓存了会漏看新 lane。"""
    key = f"{room_id}_lanes"
    try:
        q = (
            "SELECT id FROM chat_threads WHERE "
            f"json_extract(metadata, '$.botLane.roomThreadId') = '{room_id}';"
        )
        out2 = subprocess.run(
            ["sqlite3", f"file:{DB_PATH}?mode=ro", q],
            timeout=5, capture_output=True, text=True, check=True,
        )
        lanes = [x.strip() for x in out2.stdout.splitlines() if x.strip()]
        if lanes:
            st[key] = lanes
    except Exception as e:
        log(f"lane lookup failed: {e}")
        lanes = st.get(key) or []
    return lanes


def timeout_alert(room_id, now, dry_run=False):
    """连续超时告警：最近 30 分钟内同一房间 >=2 次 turn failed: timed out 就弹桌面通知提醒 Owner。"""
    path = _native_log_path()
    if not path:
        return
    try:
        with open(path, "r", errors="ignore") as f:
            lines = f.readlines()[-4000:]
    except Exception:
        return
    cutoff = now - 30 * 60
    hits = []
    for line in lines:
        if "turn failed: timed out" not in line or f"in {room_id}" not in line:
            continue
        try:
            ts = time.mktime(time.strptime(line[:19], "%Y/%m/%d %H:%M:%S"))
        except Exception:
            continue
        if ts >= cutoff:
            hits.append(line[:120].strip())
    st = load_state()
    key = f"timeout_alert:{room_id}"
    last = st.get(key, 0)
    if len(hits) >= 2 and now - last >= 30 * 60:
        log(f"timeout alert: {len(hits)} timeouts in 30m")
        if not dry_run:
            notify("Alma 房间连续超时", f"近 30 分钟房间出现 {len(hits)} 次回合超时（10 分钟上限），建议改用 claude 派工或拆小任务")
            st[key] = now
            save_state(st)


def herdr_reports(room_id, now, dry_run=False):
    """把开发经理派出的 herdr 子会话完成状态回报到房间：working -> 非 working 时在房间 @dev，
    让开发经理自己知道进度并上报（alma herdr follow 在 bot lane 不可用）。"""
    _warn_scope_once()
    try:
        data = api_get("/herdr/workspaces")
        groups = (api_get("/herdr/groups") or {}).get("groups") or {}
    except Exception as e:
        log(f"herdr query failed: {e}")
        return
    # /lead/all 失败不应连带丢掉整个 herdr 保底回报：单独包 try，失败退化为空列表。
    try:
        leads = (api_get("/lead/all") or {}).get("leads") or []
    except Exception as e:
        log(f"lead query failed: {e}")
        leads = []
    # lead spawn 的子会话停下时 Alma 自动投 <lead-report> 回 lead lane（开发经理自取）；
    # watchdog 只对非 lead 的 herdr 会话（alma herdr new 派的）发回报，作保底，避免重复通知。
    lead_children = set()
    for ld in leads:
        for ref in ld.get("children") or []:
            if isinstance(ref, str) and ref.startswith("herdr:") and "/" not in ref:
                lead_children.add(ref.split(":", 1)[1])
    st = load_state()
    key = f"herdr_seen:{room_id}"
    seen = st.get(key) or {}
    chats = []
    for w in data.get("workspaces") or []:
        for c in w.get("chats") or []:
            if c.get("agent") != "claude":
                continue
            if c.get("pane_id") in lead_children:
                continue
            if not _in_room_scope(c.get("cwd")):
                continue
            g = groups.get(c.get("tab_id")) or {}
            chats.append((c, g.get("name") or "未分组"))
    finished = []
    new_seen = {}
    for c, gname in chats:
        pid = c.get("pane_id")
        status = c.get("status") or ""
        prev = seen.get(pid)
        if prev == "working" and status != "working":
            finished.append((pid, gname, c.get("tab") or c.get("title") or ""))
        new_seen[pid] = status
    st[key] = new_seen
    if not dry_run:
        save_state(st)
    if not finished:
        log(f"herdr: no finished chats (tracking {len(new_seen)})")
        return
    for pid, gname, title in finished:
        msg = (
            f"@dev（开发经理）[herdr 回报] 你派的子会话 {pid}「{title}」（分组：{gname}）已结束运行。"
            f"请立刻读它的结果、按施工图跑门禁自测，并在房间用简短进度汇报（任务 ID + 结论 + 剩余项）；"
            f"通过就把对应任务标 done 并带证据交 @reviewer，未通过则说明卡点或重派。"
        )
        if dry_run:
            print("DRY-RUN HERDR REPORT:", msg)
            continue
        subprocess.run([ALMA_BIN, "room", "post", room_id, msg], env=clean_env(), check=False, timeout=20)
        log(f"herdr report posted: {pid} {title[:40]} ({gname})")
    if not dry_run and finished:
        pid, _, title = finished[0]
        notify("Alma herdr 子会话完成", f"已回报 @dev 验货：{pid} {title[:24]}")


def resolve_rooms():
    """本轮房间筛选：WATCHDOG_ROOM_IDS 为空 → /api/rooms 全部群聊；非空 → 只跑选中项并过群聊过滤。
    返回 {"mode", "targets", "skipped"}；/api/rooms 拉取失败且无选中项时返回 None。"""
    selected = [rid for rid in ROOM_IDS if ROOM_ID_RE.match(rid)]
    try:
        payload = api_get("/rooms")
        rooms = payload.get("rooms") if isinstance(payload, dict) else payload
        if not isinstance(rooms, list):
            rooms = []
        by_id = {}
        for r in rooms:
            if isinstance(r, dict):
                rid = str(r.get("threadId") or r.get("id") or "")
                if rid:
                    by_id[rid] = r
    except Exception as e:
        if selected:
            log(f"warn: rooms list unavailable, using selected ids as-is: {e}")
            return {"mode": "selected", "targets": list(selected), "skipped": []}
        log(f"error: rooms list unavailable: {e}")
        return None

    if selected:
        targets, skipped = [], []
        for rid in selected:
            r = by_id.get(rid)
            if r and _is_group_room(r):
                targets.append(rid)
            else:
                skipped.append(rid)
                if r:
                    log(f"skip non-group room {rid} (mode={r.get('mode')}, members={len(r.get('members') or [])})")
                else:
                    log(f"skip unknown room {rid}")
        if not targets:
            log(f"warn: all selected rooms skipped (non-group): {','.join(skipped)}")
        log(f"rooms: selected ({len(targets)}/{len(selected)})")
        return {"mode": "selected", "targets": targets, "skipped": skipped}

    targets, skipped = [], []
    for r in rooms:
        if not isinstance(r, dict):
            continue
        rid = str(r.get("threadId") or r.get("id") or "")
        if not rid:
            continue
        if _is_group_room(r):
            targets.append(rid)
        else:
            skipped.append(rid)
            log(f"skip non-group room {rid} (mode={r.get('mode')}, members={len(r.get('members') or [])})")
    if not targets:
        log("warn: no group room to watch")
    log(f"rooms: all ({len(targets)} group, {len(skipped)} skipped)")
    return {"mode": "all", "targets": targets, "skipped": skipped}


def patrol_room(room_id, dry_run=False):
    st = load_state()
    rkey = f"room:{room_id}"
    rstate = st.get(rkey, {})

    try:
        room = api_get(f"/rooms/{room_id}")
    except Exception as e:
        log(f"api error: {e}")
        return

    if room.get("paused"):
        log("skip: room paused")
        return
    goal = room.get("goal") or {}
    if goal.get("status") not in ("executing", "review"):
        log(f"skip: goal status={goal.get('status')}")
        return

    tasks = goal.get("tasks") or []
    done_ids = {t.get("id") for t in tasks if t.get("status") == "done"}
    pending_open = [t for t in tasks if t.get("status") in ("todo", "running", "blocked", "failed")]
    ready = [
        t for t in pending_open
        if all(d in done_ids for d in (t.get("dependsOn") or []))
    ]
    if not pending_open:
        log("all tasks done")
        return
    if not ready:
        log(f"no ready tasks (pending={len(pending_open)} blocked on deps)")
        return

    lanes = get_lane_ids(room_id, st)
    threads = []
    for tid in [room_id] + lanes:
        try:
            t = api_get(f"/threads/{tid}?tail=1") or {}
            threads.append(t)
        except Exception as e:
            log(f"thread query error for {tid}: {e}")
    save_state(st)

    for t in threads:
        if t.get("isGenerating"):
            log(f"active: {t.get('title', t.get('id'))} isGenerating")
            return

    now = time.time()
    last_activity = max([parse_ts(room.get("updatedAt"))] + [parse_ts(t.get("updatedAt")) for t in threads])
    silent_sec = now - last_activity if last_activity else 999999
    if silent_sec < SILENCE_SEC:
        log(f"quiet but within window: {int(silent_sec)}s < {SILENCE_SEC}s")
        return

    sig = ",".join(sorted(t.get("id") for t in ready))
    if rstate.get("sig") != sig:
        rstate = {"sig": sig, "wakes": 0, "lastWakeAt": 0, "lastNotifyAt": 0}

    titles = "、".join((t.get("title") or t.get("id"))[:24] for t in ready[:3])
    if rstate["wakes"] >= MAX_WAKES:
        if now - rstate.get("lastNotifyAt", 0) >= 3600:
            log(f"fuse tripped: wakes={rstate['wakes']}, notify owner")
            if not dry_run:
                notify("Alma 房间停滞熔断", f"「{room.get('title')}」任务「{titles}」自动唤醒 {MAX_WAKES} 次未推进，请人工查看")
                rstate["lastNotifyAt"] = now
        st[rkey] = rstate
        save_state(st)
        return

    if now - rstate.get("lastWakeAt", 0) < COOLDOWN_SEC:
        log(f"in cooldown: {int(now - rstate['lastWakeAt'])}s")
        return

    msg = (
        f"@alma [自动巡检] 房间已静默 {int(silent_sec // 60)} 分钟且无成员在生成，"
        f"但仍有依赖已就绪的未完成任务：{titles}（任务 ID：{sig}）。"
        f"请协调处理：先只读核查对应成员的上次执行是否超时或卡住，随后优先唤醒「最靠前的首个未完成任务」（任务 ID：{ready[0].get('id')}）的负责人继续推进，严格按房间原定串行门禁顺序，不要跳序解锁后续任务；"
        f"不要重做已 done 的任务，每次只指派 1 位下一棒。"
    )
    if dry_run:
        print("DRY-RUN WOULD WAKE:")
        print(msg)
        return

    subprocess.run([ALMA_BIN, "room", "post", room_id, msg], env=clean_env(), check=False, timeout=20)
    rstate["wakes"] += 1
    rstate["lastWakeAt"] = now
    st[rkey] = rstate
    save_state(st)
    log(f"WAKE #{rstate['wakes']} posted to room: {titles}")
    notify("Alma 房间停滞已自动唤醒", f"已唤醒 @alma 处理：{titles}")


def main():
    dry_run = "--dry-run" in sys.argv
    cli_room = next((a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--room=")), "")
    rooms_info = None
    try:
        rooms_info = resolve_rooms()
        if rooms_info is None:
            sys.exit(1)
        targets = [cli_room] if cli_room else rooms_info["targets"]
        if not targets:
            log("warn: no target rooms to patrol")
            return
        now = time.time()
        for room_id in targets:
            timeout_alert(room_id, now, dry_run=dry_run)
            herdr_reports(room_id, now, dry_run=dry_run)
            patrol_room(room_id, dry_run=dry_run)
    finally:
        if rooms_info is not None:
            out = {
                "rooms": {
                    "mode": rooms_info["mode"],
                    "count": len(rooms_info["targets"]),
                    "targets": rooms_info["targets"],
                    "skipped": rooms_info["skipped"],
                }
            }
            print("WATCHDOG_RESULT " + json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
