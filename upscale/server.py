#!/usr/bin/env python3
"""Breeze 图片超分服务（NCNN + Vulkan，调用 NAS 核显）。

- 任务来源：网页端「漫画墙 / 本地详情 → 超分」手动创建（可全章节、第几话到第几话、
  第几页到第几页）；新下载的漫画不会自动超分。
- 处理流程：读取指定范围的章节图片 → waifu2x / Real-CUGAN（Vulkan，核显）2x 放大 →
  WebP 编码 → 成功后原子替换原图；已超分过的页记录在 pageDone 中，自动跳过避免二次放大。
- 进度状态：/data/upscale/state.json（供网页端任务面板轮询）。
- 对外接口（Nginx 将 /upscale/ 反代到本服务）：
    GET  /health
    GET  /state
    GET  /system[?refresh=1]
    POST /config
    POST /jobs                {source, comicId, title?, chapterFrom?, chapterTo?, pageFrom?, pageTo?, force?}
    POST /jobs/<id>/cancel
    POST /jobs/<id>/retry
    POST /jobs/clear
    DELETE /jobs/<id>
    POST /forget              {source, comicId}
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

try:
    import xxhash
except Exception:  # pragma: no cover
    xxhash = None

DATA_DIR = Path(os.environ.get("BREEZE_DATA_DIR", "/data"))
DOWNLOADS_DIR = DATA_DIR / "downloads"
WORK_DIR = DATA_DIR / "upscale"
STATE_FILE = WORK_DIR / "state.json"
TMP_DIR = WORK_DIR / "tmp"
API_BASE = os.environ.get("BREEZE_API", "http://server:8080").rstrip("/")
BIN_DIR = Path(os.environ.get("UPSCALE_BIN_DIR", "/opt/upscale/bin"))
MODEL_DIR = Path(os.environ.get("UPSCALE_MODEL_DIR", "/opt/upscale/models"))
PORT = int(os.environ.get("UPSCALE_PORT", "8090"))
SCALE = 2
WEBP_QUALITY = 92
TOOL_TIMEOUT_SEC = 900

DEFAULT_CONFIG = {
    "auto": False,
    "threshold": "p1080",
    "concurrency": 8,
    "tileSize": 256,
    "mode": "quality",
    "noise": "noise1",
}
THRESHOLD_PX = {"p540": 540, "p720": 720, "p1080": 1080, "p1440": 1440, "p2160": 2160}
NOISE_MAP = {"conservative": 0, "noise0": -1, "noise1": 1, "noise2": 2, "noise3": 3}
NOISE_LABEL = {
    "conservative": "保守",
    "noise0": "无降噪",
    "noise1": "降噪 1",
    "noise2": "降噪 2",
    "noise3": "降噪 3",
}

ENGINES = [
    {
        "id": "waifu2x",
        "name": "waifu2x-ncnn-vulkan",
        "bin": "waifu2x-ncnn-vulkan",
        "model": "waifu2x/models-cunet",
        "modelLabel": "models-cunet",
        "strategy": "efficiency",
        "strategyLabel": "效率优先",
        "scale": SCALE,
        "desc": "waifu2x（cunet）· 效率优先，适合快速批量放大",
    },
    {
        "id": "realcugan",
        "name": "realcugan-ncnn-vulkan",
        "bin": "realcugan-ncnn-vulkan",
        "model": "realcugan/models-se",
        "modelLabel": "models-se",
        "strategy": "quality",
        "strategyLabel": "质量优先",
        "scale": SCALE,
        "desc": "Real-CUGAN（models-se）· 质量优先，线条与文字更清晰",
    },
]

STATE_LOCK = threading.RLock()
WAKE = threading.Condition(STATE_LOCK)
SYS_LOCK = threading.Lock()
_SYS_CACHE = {"at": 0, "data": None}


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class Cancelled(Exception):
    pass


def now_ms():
    return int(time.time() * 1000)


def default_state():
    return {
        "version": 1,
        "config": dict(DEFAULT_CONFIG),
        "jobs": [],
        "rev": {},
        "completed": {},
        "pageDone": {},   # 章节已超分过的页（章内 1-based 页号），避免范围超分重复放大
        "autoSince": 0,
        "autoChecked": {},
    }


STATE = default_state()


# ----------------------------------------------------------------------------
# 路径编码（与 breeze-core paths.rs 的 xxh3_128 十进制保持一致）
# ----------------------------------------------------------------------------
def encode_path(text):
    raw = str(text).strip().encode("utf-8")
    if xxhash is None:
        raise RuntimeError("缺少 python3-xxhash，无法计算下载目录哈希")
    if hasattr(xxhash, "xxh3_128_intdigest"):
        return "f_" + str(xxhash.xxh3_128_intdigest(raw))
    if hasattr(xxhash, "xxh3_128_hexdigest"):
        return "f_" + str(int(xxhash.xxh3_128_hexdigest(raw), 16))
    raise RuntimeError("xxhash 版本不支持 xxh3_128")


def chapter_dir(source, comic_id, chapter_key):
    # 新布局：下载记录里的 storageRoot 指向「漫画名」文件夹，按它拼章节目录；
    # 取不到（历史数据/接口异常）时回退旧的 hash 布局。
    try:
        data = api_get("/api/v1/downloads/comics/%s/%s" % (q(source), q(comic_id)))
        raw = str(((data or {}).get("comic") or {}).get("storageRoot") or "")
        if raw.startswith(str(DOWNLOADS_DIR) + "/"):
            root = Path(raw)
            if root.is_dir():
                return root / encode_path(str(chapter_key))
    except Exception:
        pass
    return DOWNLOADS_DIR / encode_path(source) / encode_path(str(comic_id)) / encode_path(str(chapter_key))


def comic_key(source, comic_id):
    return str(source) + ":" + str(comic_id)


def chapter_done_key(source, comic_id, chapter_key):
    return str(source) + ":" + str(comic_id) + ":" + str(chapter_key)


# ----------------------------------------------------------------------------
# 状态持久化
# ----------------------------------------------------------------------------
def save_state():
    with STATE_LOCK:
        try:
            WORK_DIR.mkdir(parents=True, exist_ok=True)
            tmp = STATE_FILE.with_suffix(".json.%d.tmp" % os.getpid())
            tmp.write_text(json.dumps(STATE, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, STATE_FILE)
        except Exception:
            traceback.print_exc()


def load_state():
    global STATE
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    if STATE_FILE.exists():
        try:
            raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                st = default_state()
                st.update(raw)
                cfg = dict(DEFAULT_CONFIG)
                cfg.update(raw.get("config") or {})
                st["config"] = cfg
                for k in ("jobs", "rev", "completed", "autoChecked", "pageDone"):
                    if not isinstance(st.get(k), (list if k == "jobs" else dict)):
                        st[k] = [] if k == "jobs" else {}
                STATE = st
        except Exception:
            traceback.print_exc()
    # 重启自愈：中断的任务标记失败，可手动重试；清理临时目录
    with STATE_LOCK:
        for job in STATE["jobs"]:
            if job.get("status") in ("queued", "running"):
                job["status"] = "failed"
                job["error"] = "服务重启，任务已中断，可点击重试"
                job["finishedAt"] = now_ms()
                for ch in job.get("chapters") or []:
                    if ch.get("status") == "running":
                        ch["status"] = "failed"
                        ch["error"] = "服务重启中断"
                    elif ch.get("status") == "queued":
                        ch["status"] = "cancelled"
        save_state()
    shutil.rmtree(TMP_DIR, ignore_errors=True)


def clean_config(patch):
    cfg = dict(STATE["config"])
    if "auto" in patch:
        cfg["auto"] = bool(patch.get("auto"))
    if "threshold" in patch and patch.get("threshold") in THRESHOLD_PX:
        cfg["threshold"] = patch["threshold"]
    if "concurrency" in patch:
        try:
            v = int(patch["concurrency"])
            if v in (0, 1, 2, 4, 6, 8):
                cfg["concurrency"] = v
        except Exception:
            pass
    if "tileSize" in patch:
        try:
            v = int(patch["tileSize"])
            if v in (0, 128, 256, 512, 1024):
                cfg["tileSize"] = v
        except Exception:
            pass
    if "mode" in patch and patch.get("mode") in ("efficiency", "quality"):
        cfg["mode"] = patch["mode"]
    if "noise" in patch and patch.get("noise") in NOISE_MAP:
        cfg["noise"] = patch["noise"]
    return cfg


def update_config(patch):
    with STATE_LOCK:
        before = STATE["config"].get("auto")
        cfg = clean_config(patch or {})
        STATE["config"] = cfg
        if cfg.get("auto") and not before:
            STATE["autoSince"] = now_ms()
        save_state()
        return dict(cfg)


def public_state():
    with STATE_LOCK:
        return {
            "config": dict(STATE["config"]),
            "jobs": json.loads(json.dumps(STATE["jobs"])),
            "rev": json.loads(json.dumps(STATE["rev"])),
            "completed": json.loads(json.dumps(STATE["completed"])),
            "pageDone": json.loads(json.dumps(STATE.get("pageDone") or {})),
            "autoSince": STATE.get("autoSince", 0),
            "serverTime": now_ms(),
        }


# ----------------------------------------------------------------------------
# breeze-server 内部 API
# ----------------------------------------------------------------------------
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def api_get(path, timeout=20):
    url = API_BASE + path
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with OPENER.open(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")[:200]
        except Exception:
            pass
        if e.code == 404:
            raise ApiError(404, "未找到已下载的漫画数据")
        raise ApiError(502, "breeze-server 返回 %s：%s" % (e.code, body or e.reason))
    except Exception as e:
        raise ApiError(502, "无法连接 breeze-server：%s" % e)


def q(seg):
    return urllib.parse.quote(str(seg), safe="")


# ----------------------------------------------------------------------------
# 引擎与命令
# ----------------------------------------------------------------------------
def engine_for_config(cfg):
    want = "efficiency" if (cfg or {}).get("mode") == "efficiency" else "quality"
    for e in ENGINES:
        if e["strategy"] == want:
            return e
    return ENGINES[-1]


def engine_label(cfg):
    e = engine_for_config(cfg)
    noise = NOISE_LABEL.get((cfg or {}).get("noise"), str((cfg or {}).get("noise") or "-"))
    return "%s · %dx · %s" % (e["name"], e["scale"], noise)


def build_cmd(cfg, inp, outp):
    e = engine_for_config(cfg)
    noise = NOISE_MAP.get((cfg or {}).get("noise") or "noise1", 1)
    try:
        tile = int((cfg or {}).get("tileSize") or 0)
    except Exception:
        tile = 0
    if tile < 0:
        tile = 0
    try:
        conc = int((cfg or {}).get("concurrency") if (cfg or {}).get("concurrency") is not None else 8)
    except Exception:
        conc = 8
    proc = 2 if conc <= 0 else max(1, min(8, conc))
    bin_path = BIN_DIR / e["bin"]
    model_path = MODEL_DIR / e["model"]
    return [
        str(bin_path),
        "-i", str(inp),
        "-o", str(outp),
        "-s", str(SCALE),
        "-n", str(noise),
        "-t", str(tile),
        "-m", str(model_path),
        "-g", "0",
        "-j", "1:%d:1" % proc,
    ]


def run_tool(cmd, log_path, cancel_check):
    """运行 ncnn 工具，返回 ('ok'|'failed'|'cancelled', 日志尾部)。"""
    with open(log_path, "wb") as logf:
        proc = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        started = time.time()
        status = "failed"
        while True:
            if cancel_check():
                try:
                    proc.kill()
                except Exception:
                    pass
                proc.wait()
                status = "cancelled"
                break
            rc = proc.poll()
            if rc is not None:
                status = "ok" if rc == 0 else "failed"
                break
            if time.time() - started > TOOL_TIMEOUT_SEC:
                try:
                    proc.kill()
                except Exception:
                    pass
                proc.wait()
                with open(log_path, "ab") as f:
                    f.write(b"\n[upscale] timeout, process killed\n")
                status = "failed"
                break
            time.sleep(0.15)
    tail = ""
    try:
        tail = Path(log_path).read_text(encoding="utf-8", errors="replace")[-400:].strip()
    except Exception:
        pass
    return status, tail


def sniff_ext(path):
    try:
        with open(path, "rb") as f:
            head = f.read(16)
    except Exception:
        return ""
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if head[:2] == b"\xff\xd8":
        return ".jpg"
    return ""


def prepare_input(src, dst_dir, idx):
    ext = sniff_ext(src)
    if ext:
        dst = dst_dir / ("p%05d%s" % (idx, ext))
        try:
            os.link(src, dst)
        except Exception:
            shutil.copy2(src, dst)
        return dst
    # 非 jpg/png/webp：交给 Pillow 转成 PNG 再超分
    dst = dst_dir / ("p%05d.png" % idx)
    with Image.open(src) as im:
        im.convert("RGB").save(dst, "PNG")
    return dst


def image_size(path):
    try:
        with Image.open(path) as im:
            return im.size
    except Exception:
        return (0, 0)


# ----------------------------------------------------------------------------
# 任务执行
# ----------------------------------------------------------------------------
def find_job_locked(job_id):
    for j in STATE["jobs"]:
        if j.get("id") == job_id:
            return j
    return None


def finalize_job_locked(job, force_status=None):
    chs = job.get("chapters") or []
    done = sum(1 for c in chs if c.get("status") in ("done", "skipped"))
    failed = sum(1 for c in chs if c.get("status") == "failed")
    if force_status:
        status = force_status
    elif job.get("cancelRequested"):
        status = "cancelled"
    elif failed == 0 and done == len(chs):
        status = "done"
    elif done > 0:
        status = "partial"
    elif failed > 0:
        status = "failed"
    else:
        status = "cancelled"
    job["status"] = status
    job["finishedAt"] = now_ms()
    job["currentChapter"] = ""
    job["doneChapters"] = done
    job["totalChapters"] = len(chs)
    job["totalPages"] = sum(int(c.get("pageCount") or 0) for c in chs)
    job["donePages"] = sum(int(c.get("donePages") or 0) for c in chs)


def process_chapter(job_id, ch_index, cancel_check):
    """处理一章：全部页成功后才用超分结果替换原图；失败/取消不改动原图。"""
    with STATE_LOCK:
        job = find_job_locked(job_id)
        if not job:
            raise Cancelled()
        source = job["source"]
        comic_id = job["comicId"]
        opts = dict(job.get("options") or STATE["config"])
        ch = job["chapters"][ch_index]
        key = ch["key"]
        dk = chapter_done_key(source, comic_id, key)
        done_pages = set(int(x) for x in (STATE.get("pageDone") or {}).get(dk, []))
        pg_from = max(1, int(ch.get("pageFrom") or 1))
        pg_to = int(ch.get("pageTo") or 0) or 10 ** 9

    cdir = chapter_dir(source, comic_id, key)
    if not cdir.is_dir():
        raise RuntimeError("未找到章节图片目录（%s）" % cdir.name)
    files = sorted(p for p in cdir.iterdir() if p.is_file() and not p.name.startswith("."))
    if not files:
        raise RuntimeError("章节目录中没有图片文件")
    # 只处理本次范围的页，并跳过历史上已超分过的页（避免二次放大）
    todo = [i for i in range(len(files)) if pg_from <= i + 1 <= pg_to and (i + 1) not in done_pages]
    if not todo:
        return {"pages": 0, "pageDone": [], "chapterPages": len(files),
                "beforeBytes": 0, "afterBytes": 0,
                "widthBefore": 0, "heightBefore": 0, "widthAfter": 0, "heightAfter": 0,
                "engineLabel": engine_label(opts), "engine": engine_for_config(opts)["id"]}
    picked = [files[i] for i in todo]

    staging = TMP_DIR / job_id / ("ch%d" % ch_index)
    in_dir = staging / "in"
    out_dir = staging / "out"
    final_dir = staging / "final"
    for d in (in_dir, out_dir, final_dir):
        d.mkdir(parents=True, exist_ok=True)

    before_w, before_h = image_size(picked[0])
    after_w, after_h = 0, 0
    before_bytes = sum(p.stat().st_size for p in picked)
    after_bytes = 0
    results = []
    engine = engine_for_config(opts)
    try:
        for n, src in enumerate(picked):
            if cancel_check():
                raise Cancelled()
            inp = prepare_input(src, in_dir, n)
            outp = out_dir / ("p%05d.png" % n)
            log_path = staging / ("tool%05d.log" % n)
            cmd = build_cmd(opts, inp, outp)
            status, log_tail = run_tool(cmd, log_path, cancel_check)
            if status == "cancelled":
                raise Cancelled()
            if status != "ok" or not outp.exists():
                msg = "第 %d/%d 页超分失败" % (n + 1, len(picked))
                if log_tail:
                    msg += "：" + " ".join(log_tail.splitlines()[-2:])[-200:]
                raise RuntimeError(msg)
            final = final_dir / src.name
            with Image.open(outp) as im:
                rgb = im.convert("RGB")
                w, h = rgb.size
                rgb.save(final, "WEBP", quality=WEBP_QUALITY, method=4)
            os.chmod(final, 0o644)
            after_bytes += final.stat().st_size
            if i == 0:
                after_w, after_h = w, h
            results.append((final, src))
            # 清理单页临时文件
            for tmp in (inp, outp):
                try:
                    tmp.unlink()
                except Exception:
                    pass
            with STATE_LOCK:
                j = find_job_locked(job_id)
                if not j:
                    raise Cancelled()
                c = j["chapters"][ch_index]
                c["donePages"] = n + 1
                if i == 0:
                    c["widthBefore"], c["heightBefore"] = before_w, before_h
                    c["widthAfter"], c["heightAfter"] = after_w, after_h
                j["donePages"] = sum(int(x.get("donePages") or 0) for x in j["chapters"])
                save_state()

        # 整章成功：逐页原子替换原图
        for final, src in results:
            os.replace(final, src)
        return {
            "pages": len(results),
            "pageDone": [i + 1 for i in todo],
            "chapterPages": len(files),
            "beforeBytes": before_bytes,
            "afterBytes": after_bytes,
            "widthBefore": before_w,
            "heightBefore": before_h,
            "widthAfter": after_w,
            "heightAfter": after_h,
            "engineLabel": engine_label(opts),
            "engine": engine["id"],
        }
    finally:
        # 提交后 final 文件已被 rename 走；取消/失败/剩余临时文件一并清理
        shutil.rmtree(staging, ignore_errors=True)


def is_cancelled(job_id):
    with STATE_LOCK:
        j = find_job_locked(job_id)
        if not j:
            return True
        return bool(j.get("cancelRequested")) or bool(j.get("removed"))


def run_job(job_id):
    try:
        while True:
            with STATE_LOCK:
                job = find_job_locked(job_id)
                if not job:
                    return
                if job.get("cancelRequested"):
                    for c in job["chapters"]:
                        if c.get("status") == "queued":
                            c["status"] = "cancelled"
                    finalize_job_locked(job, "cancelled")
                    save_state()
                    return
                idx = None
                for i, c in enumerate(job["chapters"]):
                    if c.get("status") == "queued":
                        idx = i
                        break
                if idx is None:
                    finalize_job_locked(job)
                    save_state()
                    return
                ch = job["chapters"][idx]
                dk = chapter_done_key(job["source"], job["comicId"], ch["key"])
                if dk in STATE["completed"]:
                    ch["status"] = "skipped"
                    ch["donePages"] = int(ch.get("pageCount") or 0)
                    job["doneChapters"] = sum(1 for c in job["chapters"] if c.get("status") in ("done", "skipped"))
                    job["donePages"] = sum(int(c.get("donePages") or 0) for c in job["chapters"])
                    save_state()
                    continue
                ch["status"] = "running"
                ch["startedAt"] = now_ms()
                ch["finishedAt"] = 0
                ch["donePages"] = 0
                ch["error"] = ""
                job["currentChapter"] = ch["key"]
                save_state()

            ck = is_cancelled
            try:
                res = process_chapter(job_id, idx, lambda: ck(job_id))
                with STATE_LOCK:
                    job = find_job_locked(job_id)
                    if not job:
                        return
                    ch = job["chapters"][idx]
                    stamp = now_ms()
                    if res["pages"] == 0:  # 本范围已全部超分过，无需重复处理
                        ch["status"] = "skipped"
                        ch["donePages"] = int(ch.get("pageCount") or 0)
                    else:
                        ch["status"] = "done"
                        ch["donePages"] = res["pages"]
                    ch["finishedAt"] = stamp
                    for k in ("widthBefore", "heightBefore", "widthAfter", "heightAfter", "beforeBytes", "afterBytes"):
                        ch[k] = res[k]
                    job["donePages"] = sum(int(x.get("donePages") or 0) for x in job["chapters"])
                    job["doneChapters"] = sum(1 for x in job["chapters"] if x.get("status") in ("done", "skipped"))
                    dk = chapter_done_key(job["source"], job["comicId"], ch["key"])
                    # 记录已超分过的具体页：范围超分时只替换指定页，之后全章节超分也不会二次放大
                    pset = set(int(x) for x in (STATE.setdefault("pageDone", {}).get(dk) or []))
                    pset.update(int(x) for x in (res.get("pageDone") or []))
                    STATE["pageDone"][dk] = sorted(pset)
                    chapter_pages = int(ch.get("chapterPages") or res.get("chapterPages") or 0)
                    if chapter_pages > 0 and pset.issuperset(set(range(1, chapter_pages + 1))):
                        STATE["completed"][dk] = {
                            "at": stamp,
                            "pages": chapter_pages,
                            "engine": res["engineLabel"],
                            "widthBefore": res["widthBefore"],
                            "heightBefore": res["heightBefore"],
                            "widthAfter": res["widthAfter"],
                            "heightAfter": res["heightAfter"],
                            "beforeBytes": res["beforeBytes"],
                            "afterBytes": res["afterBytes"],
                        }
                    else:
                        STATE["completed"].pop(dk, None)  # 仍有未超分页，不能标记为整章完成
                    rc = STATE["rev"].setdefault(comic_key(job["source"], job["comicId"]), {})
                    rc[str(ch["key"])] = stamp
                    rc["_comic"] = stamp
                    save_state()
            except Cancelled:
                with STATE_LOCK:
                    job = find_job_locked(job_id)
                    if not job:
                        return
                    ch = job["chapters"][idx]
                    ch["status"] = "cancelled"
                    ch["finishedAt"] = now_ms()
                    for c in job["chapters"]:
                        if c.get("status") == "queued":
                            c["status"] = "cancelled"
                    job["cancelRequested"] = True
                    finalize_job_locked(job, "cancelled")
                    save_state()
                    return
            except Exception as e:
                err = str(e) or e.__class__.__name__
                traceback.print_exc()
                with STATE_LOCK:
                    job = find_job_locked(job_id)
                    if not job:
                        return
                    ch = job["chapters"][idx]
                    ch["status"] = "failed"
                    ch["error"] = err[:500]
                    ch["finishedAt"] = now_ms()
                    job["error"] = err[:500]
                    save_state()
    except Exception:
        traceback.print_exc()
        with STATE_LOCK:
            job = find_job_locked(job_id)
            if job and job.get("status") == "running":
                job["status"] = "failed"
                job["error"] = "任务执行异常，请查看服务日志"
                job["finishedAt"] = now_ms()
                save_state()


def worker_loop():
    while True:
        job_id = None
        with WAKE:
            if not any(j.get("status") == "queued" for j in STATE["jobs"]):
                WAKE.wait(timeout=5)
            for j in STATE["jobs"]:
                if j.get("status") == "queued":
                    j["status"] = "running"
                    j["startedAt"] = now_ms()
                    j["finishedAt"] = 0
                    j["error"] = ""
                    job_id = j["id"]
                    save_state()
                    break
        if not job_id:
            continue
        try:
            run_job(job_id)
        except Exception:
            traceback.print_exc()


# ----------------------------------------------------------------------------
# 创建 / 重试 / 取消 / 删除
# ----------------------------------------------------------------------------
def trim_jobs_locked():
    while len(STATE["jobs"]) > 40:
        for i in range(len(STATE["jobs"]) - 1, -1, -1):
            if STATE["jobs"][i].get("status") not in ("queued", "running"):
                del STATE["jobs"][i]
                break
        else:
            del STATE["jobs"][-1]


def _int_or_none(v):
    try:
        n = int(v)
        return n if n > 0 else None
    except Exception:
        return None


def chapter_file_count(source, comic_id, key, fallback=0):
    """章节目录里的实际图片数（决定页范围的真实边界）。"""
    cdir = chapter_dir(source, comic_id, key)
    try:
        if cdir.is_dir():
            return len([p for p in cdir.iterdir() if p.is_file() and not p.name.startswith(".")])
    except Exception:
        pass
    return max(0, int(fallback or 0))


def create_job(source, comic_id, title="", force=False, chapters_filter=None,
               chapter_from=None, chapter_to=None, page_from=None, page_to=None, auto=False):
    """创建超分任务。

    chapters_filter : 章节 key 列表（自动扫描用）
    chapter_from/to : 章节序号范围（1-based，按下载详情顺序），即「第几话到第几话」
    page_from/to    : 所选章节内的连续页码范围（1-based），即「第几页到第几页」
    force           : 忽略已超分记录，重新放大（默认会自动跳过已超分过的页）
    """
    source = str(source or "").strip()
    comic_id = str(comic_id or "").strip()
    if not source or not comic_id:
        raise ApiError(400, "缺少 source 或 comicId")
    detail = api_get("/api/v1/downloads/comics/%s/%s" % (q(source), q(comic_id)))
    comic = (detail or {}).get("comic") or {}
    all_chs = comic.get("chapters") or []
    if not all_chs:
        raise ApiError(404, "该漫画没有已下载章节")
    title = title or comic.get("title") or comic_id
    wanted = None
    if chapters_filter is not None:
        wanted = {str(k) for k in chapters_filter}
    cf, ct = _int_or_none(chapter_from), _int_or_none(chapter_to)
    if cf or ct:
        cf = max(1, min(cf or 1, len(all_chs)))
        ct = max(1, min(ct or len(all_chs), len(all_chs)))
        if cf > ct:
            cf, ct = ct, cf
    pf, pt = _int_or_none(page_from), _int_or_none(page_to)
    if pf and pt and pf > pt:
        pf, pt = pt, pf

    # 按详情顺序挑出候选章节（保持顺序，页码范围按此顺序连续计数）
    sel = []
    for i, c in enumerate(all_chs, 1):
        key = str(c.get("key") if c.get("key") is not None else (c.get("id") or ""))
        if not key:
            continue
        if wanted is not None and key not in wanted:
            continue
        if cf is not None and not (cf <= i <= ct):
            continue
        sel.append((c, key))
    if not sel:
        raise ApiError(400, "所选章节范围内没有已下载章节")

    with WAKE:
        for j in STATE["jobs"]:
            if j.get("source") == source and j.get("comicId") == comic_id and j.get("status") in ("queued", "running"):
                return {"job": j, "existing": True}
        # 预先统计每章实际页数，用于把「全书第 X~Y 页」换算成章内页范围
        counts = [(c, key, chapter_file_count(source, comic_id, key, c.get("pageCount"))) for c, key in sel]
        total_sel_pages = sum(n for _, _, n in counts)
        if pf:
            pf = min(pf, max(1, total_sel_pages))
        if pt:
            pt = min(pt, max(1, total_sel_pages))
        chs = []
        skipped = 0
        cursor = 0
        for c, key, n in counts:
            a, b = cursor, cursor + n
            cursor = b
            if n <= 0:
                skipped += 1
                continue
            lo = max(a, (pf - 1) if pf else a)
            hi = min(b, pt if pt else b)
            if lo >= hi:
                skipped += 1
                continue
            c_from, c_to = lo - a + 1, hi - a
            dk = chapter_done_key(source, comic_id, key)
            if (not force) and dk in STATE["completed"]:
                skipped += 1
                continue
            done = set(int(x) for x in (STATE.get("pageDone") or {}).get(dk, []))
            todo = [p for p in range(c_from, c_to + 1) if force or p not in done]
            if not todo:
                skipped += 1
                continue
            chs.append({
                "key": key,
                "title": c.get("title") or key,
                "order": c.get("order") or 0,
                "chapterPages": n,          # 该章实际总页数
                "pageFrom": c_from,          # 本次涉及的章内起始页
                "pageTo": c_to,              # 本次涉及的章内结束页
                "pageCount": len(todo),      # 本次实际要处理的页数（进度分母）
                "donePages": 0,
                "status": "queued",
                "error": "",
                "startedAt": 0,
                "finishedAt": 0,
            })
        if not chs:
            raise ApiError(409, "所选范围内的图片均已超分" if not auto else "没有需要自动超分的章节")
        opts = dict(STATE["config"])
        scope = "全部章节"
        if cf is not None:
            scope = "第 %d~%d 话" % (cf, ct)
        if pf or pt:
            scope += " · 第 %d~%d 页" % (pf or 1, pt or total_sel_pages)
        job = {
            "id": "u_" + uuid.uuid4().hex[:10],
            "source": source,
            "comicId": comic_id,
            "title": title,
            "auto": bool(auto),
            "scope": scope,
            "status": "queued",
            "createdAt": now_ms(),
            "startedAt": 0,
            "finishedAt": 0,
            "totalChapters": len(chs),
            "doneChapters": 0,
            "totalPages": sum(c["pageCount"] for c in chs),
            "donePages": 0,
            "currentChapter": "",
            "error": "",
            "options": opts,
            "engine": engine_label(opts),
            "chapters": chs,
            "skipped": skipped,
        }
        STATE["jobs"].insert(0, job)
        trim_jobs_locked()
        save_state()
        WAKE.notify_all()
        return {"job": json.loads(json.dumps(job)), "existing": False}


def cancel_job(job_id):
    with WAKE:
        job = find_job_locked(job_id)
        if not job:
            raise ApiError(404, "任务不存在")
        if job.get("status") in ("done", "failed", "cancelled", "partial"):
            return {"ok": True, "job": job}
        job["cancelRequested"] = True
        if job.get("status") == "queued":
            for c in job["chapters"]:
                if c.get("status") == "queued":
                    c["status"] = "cancelled"
            finalize_job_locked(job, "cancelled")
        save_state()
        return {"ok": True, "job": json.loads(json.dumps(job))}


def retry_job(job_id):
    with WAKE:
        job = find_job_locked(job_id)
        if not job:
            raise ApiError(404, "任务不存在")
        if job.get("status") in ("queued", "running"):
            raise ApiError(409, "任务正在进行中")
        reset = 0
        for c in job["chapters"]:
            dk = chapter_done_key(job["source"], job["comicId"], c.get("key"))
            if dk in STATE["completed"]:
                c["status"] = "skipped"
                c["donePages"] = int(c.get("pageCount") or 0)
                continue
            if c.get("status") in ("failed", "cancelled", "queued", "done", "skipped"):
                c["status"] = "queued"
                c["donePages"] = 0
                c["error"] = ""
                c["startedAt"] = 0
                c["finishedAt"] = 0
                reset += 1
        if not reset:
            raise ApiError(400, "没有需要重试的章节")
        job["status"] = "queued"
        job["cancelRequested"] = False
        job["error"] = ""
        job["finishedAt"] = 0
        job["startedAt"] = 0
        job["doneChapters"] = sum(1 for c in job["chapters"] if c.get("status") in ("done", "skipped"))
        job["donePages"] = sum(int(c.get("donePages") or 0) for c in job["chapters"])
        save_state()
        WAKE.notify_all()
        return {"ok": True, "job": json.loads(json.dumps(job))}


def remove_job(job_id):
    with WAKE:
        job = find_job_locked(job_id)
        if not job:
            raise ApiError(404, "任务不存在")
        job["removed"] = True
        job["cancelRequested"] = True
        STATE["jobs"] = [j for j in STATE["jobs"] if j.get("id") != job_id]
        save_state()
        return {"ok": True}


def clear_finished():
    with WAKE:
        before = len(STATE["jobs"])
        STATE["jobs"] = [j for j in STATE["jobs"] if j.get("status") in ("queued", "running")]
        save_state()
        return {"ok": True, "removed": before - len(STATE["jobs"])}


def reset_state():
    """恢复超分服务的初始状态：配置恢复默认，清空任务、历史与版本记录。"""
    with WAKE:
        for job in STATE["jobs"]:
            if job.get("status") in ("queued", "running"):
                job["cancelRequested"] = True
                job["status"] = "cancelled"
        fresh = default_state()
        STATE["config"] = fresh["config"]
        STATE["jobs"] = []
        STATE["rev"] = {}
        STATE["completed"] = {}
        STATE["pageDone"] = {}
        STATE["autoSince"] = 0
        STATE["autoChecked"] = {}
        save_state()
        WAKE.notify_all()
        return {"ok": True}


def forget_comic(source, comic_id):
    source = str(source or "").strip()
    comic_id = str(comic_id or "").strip()
    if not source or not comic_id:
        raise ApiError(400, "缺少 source 或 comicId")
    prefix = comic_key(source, comic_id) + ":"
    with WAKE:
        for j in STATE["jobs"]:
            if j.get("source") == source and j.get("comicId") == comic_id:
                j["removed"] = True
                j["cancelRequested"] = True
        STATE["jobs"] = [j for j in STATE["jobs"] if not (j.get("source") == source and j.get("comicId") == comic_id)]
        for d in (STATE["completed"], STATE.setdefault("pageDone", {}), STATE.get("autoChecked") or {}):
            for k in [k for k in d.keys() if k.startswith(prefix)]:
                d.pop(k, None)
        STATE["rev"].pop(comic_key(source, comic_id), None)
        save_state()
        return {"ok": True}


# ----------------------------------------------------------------------------
# 自动超分扫描（已停用：漫画墙的漫画下载后不自动超分，改为用户在每本漫画上手动选范围）
# 保留代码仅为兼容旧 state 与后续可能的开关；config.auto 仍供桌面/安卓客户端
# 阅读图片的「本地实时增强」使用，不再驱动服务端批量入队。
# ----------------------------------------------------------------------------
def auto_scan():
    return
    with STATE_LOCK:
        cfg = dict(STATE["config"])
        if not cfg.get("auto"):
            return
        auto_since = int(STATE.get("autoSince") or 0)
    if auto_since <= 0:
        with STATE_LOCK:
            STATE["autoSince"] = now_ms()
            save_state()
        return
    try:
        data = api_get("/api/v1/downloads/comics?limit=200")
    except Exception:
        return
    items = data.get("items") or []
    threshold_px = THRESHOLD_PX.get(cfg.get("threshold"), 1080)
    for it in reversed(items):
        try:
            if int(it.get("downloadedAt") or 0) < auto_since:
                continue
        except Exception:
            continue
        src = str(it.get("source") or "")
        cid = str(it.get("comicId") or "")
        if not src or not cid:
            continue
        with STATE_LOCK:
            if any(j.get("source") == src and j.get("comicId") == cid and j.get("status") in ("queued", "running") for j in STATE["jobs"]):
                continue
        try:
            detail = api_get("/api/v1/downloads/comics/%s/%s" % (q(src), q(cid)))
        except Exception:
            continue
        chs = ((detail or {}).get("comic") or {}).get("chapters") or []
        qualifying = []
        for c in chs:
            key = str(c.get("key") if c.get("key") is not None else (c.get("id") or ""))
            if not key:
                continue
            dk = chapter_done_key(src, cid, key)
            with STATE_LOCK:
                if dk in STATE["completed"] or dk in (STATE.get("autoChecked") or {}):
                    continue
            cdir = chapter_dir(src, cid, key)
            need = False
            if cdir.is_dir():
                try:
                    files = sorted(p for p in cdir.iterdir() if p.is_file())[:4]
                    for f in files:
                        with Image.open(f) as im:
                            if im.size[0] < threshold_px:
                                need = True
                                break
                except Exception:
                    need = False
            with STATE_LOCK:
                STATE.setdefault("autoChecked", {})[dk] = now_ms()
            if need:
                qualifying.append(key)
        with STATE_LOCK:
            save_state()
        if qualifying:
            try:
                create_job(src, cid, it.get("title") or "", force=False, chapters_filter=qualifying, auto=True)
            except ApiError:
                pass


def auto_loop():
    while True:
        time.sleep(4)
        try:
            auto_scan()
        except Exception:
            traceback.print_exc()


# ----------------------------------------------------------------------------
# 系统 / 显卡检测
# ----------------------------------------------------------------------------
def parse_lspci():
    out = ""
    try:
        p = subprocess.run(["lspci", "-nnk"], capture_output=True, text=True, timeout=10)
        out = p.stdout or ""
    except Exception:
        try:
            out = Path("/proc/bus/pci/devices").read_text(errors="replace")
        except Exception:
            out = ""
    gpus = []
    cur = None
    for line in out.splitlines():
        if line and not line[0].isspace():
            low = line.lower()
            if ("vga compatible controller" in low or "3d controller" in low or "display controller" in low):
                cur = {"slot": line.split()[0] if line.split() else "", "raw": line}
                gpus.append(cur)
            else:
                cur = None
        elif cur is not None:
            m = re.search(r"Kernel driver in use:\s*(\S+)", line)
            if m:
                cur["driver"] = m.group(1)
            m = re.search(r"Kernel modules:\s*(.+)", line)
            if m:
                cur["modules"] = m.group(1).strip()
    for g in gpus:
        raw = g.get("raw", "")
        mname = re.match(r"^\S+\s+[^\]]*\[[0-9a-fA-F]{4}\]:\s*(.*)$", raw)
        name = (mname.group(1).strip() if mname else raw)
        m = re.search(r"\[([0-9a-fA-F]{4}):([0-9a-fA-F]{4})\]\s*$", name)
        if m:
            g["vendorId"] = m.group(1).lower()
            g["pciId"] = "%s:%s" % (m.group(1).lower(), m.group(2).lower())
            name = re.sub(r"\s*\[[0-9a-fA-F]{4}:[0-9a-fA-F]{4}\]\s*$", "", name).strip()
        else:
            g["vendorId"] = ""
            g["pciId"] = ""
        g["name"] = name
        low = name.lower()
        if "intel" in low:
            g["vendor"] = "Intel"
        elif "nvidia" in low:
            g["vendor"] = "NVIDIA"
        elif "amd" in low or "advanced micro devices" in low or "ati" in low:
            g["vendor"] = "AMD"
        else:
            g["vendor"] = name.split()[0] if name else ""
        g.pop("raw", None)
    return gpus


def parse_vulkaninfo():
    env = dict(os.environ)
    env["XDG_RUNTIME_DIR"] = "/tmp"
    env.pop("DISPLAY", None)
    try:
        p = subprocess.run(["vulkaninfo", "--summary"], capture_output=True, text=True, env=env, timeout=25)
        text = (p.stdout or "") + "\n" + (p.stderr or "")
    except Exception as e:
        return {"available": False, "gpus": [], "error": str(e)}
    ver = re.search(r"Vulkan Instance Version:\s*([0-9.]+)", text)
    gpus = []
    in_dev = False
    cur = None
    for line in text.splitlines():
        if line.strip().startswith("Devices:"):
            in_dev = True
            continue
        if not in_dev:
            continue
        m = re.match(r"^GPU(\d+):\s*$", line.strip())
        if m:
            cur = {"index": int(m.group(1))}
            gpus.append(cur)
            continue
        if cur is not None:
            m2 = re.match(r"^\s+([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$", line)
            if m2:
                cur[m2.group(1)] = m2.group(2)
    return {"available": bool(gpus), "instanceVersion": ver.group(1) if ver else "", "gpus": gpus}


def engine_status():
    res = []
    for e in ENGINES:
        bp = BIN_DIR / e["bin"]
        mp = MODEL_DIR / e["model"]
        exists = bp.is_file() and os.access(str(bp), os.X_OK)
        model_ok = mp.is_dir() and any(mp.glob("*.bin")) and any(mp.glob("*.param"))
        launched = False
        detail = ""
        if exists:
            try:
                p = subprocess.run([str(bp), "-h"], capture_output=True, text=True, timeout=10)
                out = (p.stdout or "") + "\n" + (p.stderr or "")
                launched = "Usage:" in out
                if not launched:
                    detail = "程序无法启动：" + " ".join(out.splitlines()[-1:])[:160]
            except Exception as ex:
                detail = "程序检测失败：%s" % ex
        else:
            detail = "未找到可执行文件"
        if exists and launched and not model_ok:
            detail = "模型文件缺失：%s" % e.get("modelLabel", e["model"])
        res.append({
            "id": e["id"],
            "name": e["name"],
            "strategy": e["strategy"],
            "strategyLabel": e["strategyLabel"],
            "scale": e["scale"],
            "model": e.get("modelLabel", e["model"]),
            "desc": e["desc"],
            "available": bool(exists and launched and model_ok),
            "detail": detail,
        })
    return res


def build_system_info():
    cpu_model = "未知 CPU"
    try:
        for line in Path("/proc/cpuinfo").read_text(errors="replace").splitlines():
            if line.lower().startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
    except Exception:
        pass
    cores = os.cpu_count() or 0
    mem_total = mem_avail = 0
    try:
        for line in Path("/proc/meminfo").read_text(errors="replace").splitlines():
            if line.startswith("MemTotal:"):
                mem_total = int(line.split()[1]) // 1024
            elif line.startswith("MemAvailable:"):
                mem_avail = int(line.split()[1]) // 1024
    except Exception:
        pass

    lspci_gpus = parse_lspci()
    vk = parse_vulkaninfo()
    vk_gpus = []
    software_gpus = []
    for g in vk.get("gpus") or []:
        nm = str(g.get("deviceName") or "")
        tp = str(g.get("deviceType") or "")
        if "llvmpipe" in nm.lower() or tp.lower() in ("cpugpu", "software"):
            software_gpus.append(nm)
        else:
            vk_gpus.append(g)

    render_nodes = sorted(str(p) for p in Path("/dev/dri").glob("renderD*")) if Path("/dev/dri").is_dir() else []
    card_nodes = sorted(str(p) for p in Path("/dev/dri").glob("card[0-9]*")) if Path("/dev/dri").is_dir() else []

    gpus = []
    for vg in vk_gpus:
        vid = str(vg.get("vendorID") or "").lower().replace("0x", "")
        matched = next((g for g in lspci_gpus if vid and g.get("vendorId") == vid), None)
        name = (matched or {}).get("name") or vg.get("deviceName") or "Vulkan 显卡"
        gpus.append({
            "name": name,
            "vulkanDevice": vg.get("deviceName") or "",
            "vendor": (matched or {}).get("vendor") or "",
            "pciId": (matched or {}).get("pciId") or "",
            "driver": (matched or {}).get("driver") or "",
            "kernelModules": (matched or {}).get("modules") or "",
            "deviceType": vg.get("deviceType") or "",
            "vulkanDriver": vg.get("driverName") or "",
            "vulkanDriverInfo": vg.get("driverInfo") or "",
            "vulkanApi": vg.get("apiVersion") or "",
            "renderNode": render_nodes[0] if render_nodes else "",
            "integrated": "INTEGRATED" in str(vg.get("deviceType") or "").upper(),
            "usable": True,
        })
    for lg in lspci_gpus:
        if not any(g.get("pciId") and lg.get("pciId") == g.get("pciId") for g in gpus):
            gpus.append({
                "name": lg.get("name") or "显卡",
                "vulkanDevice": "",
                "vendor": lg.get("vendor") or "",
                "pciId": lg.get("pciId") or "",
                "driver": lg.get("driver") or "",
                "kernelModules": lg.get("modules") or "",
                "deviceType": "",
                "vulkanDriver": "",
                "vulkanDriverInfo": "",
                "vulkanApi": "",
                "renderNode": render_nodes[0] if render_nodes else "",
                "integrated": False,
                "usable": False,
            })

    engines = engine_status()
    usable_gpu = next((g for g in gpus if g.get("usable")), None)
    available_engines = [e for e in engines if e.get("available")]
    supported = bool(usable_gpu and available_engines)
    if supported:
        primary = usable_gpu
        summary = "支持超分 · 使用核显 %s（Vulkan）" % (primary.get("vulkanDevice") or primary.get("name"))
        reason = ""
    else:
        primary = None
        if not gpus and not vk.get("available"):
            reason = "未检测到显卡：容器未挂载 /dev/dri 或系统缺少 Vulkan 驱动"
        elif not usable_gpu:
            if software_gpus:
                reason = "仅检测到软件渲染设备（%s），未发现可用的核显/显卡 Vulkan 设备" % ", ".join(software_gpus[:2])
            else:
                reason = "检测到显卡但无法通过 Vulkan 访问：%s" % (vk.get("error") or "请检查 /dev/dri 挂载与 mesa-vulkan-drivers")
        elif not available_engines:
            reason = "未找到可用的超分引擎（waifu2x / Real-CUGAN）"
        else:
            reason = "硬件超分不可用"
        summary = "暂不支持硬件超分：" + reason

    return {
        "ok": True,
        "supported": supported,
        "summary": summary,
        "reason": reason,
        "backend": "Vulkan · NCNN",
        "primaryGpu": primary.get("vulkanDevice") or primary.get("name") if primary else "",
        "gpus": gpus,
        "softwareDevices": software_gpus,
        "engines": engines,
        "cpu": {"model": cpu_model, "cores": cores},
        "memory": {"totalMB": mem_total, "availableMB": mem_avail},
        "devices": {"dri": Path("/dev/dri").is_dir(), "renderNodes": render_nodes, "cards": card_nodes},
        "vulkan": {
            "available": bool(vk.get("available")),
            "instanceVersion": vk.get("instanceVersion") or "",
            "deviceCount": len(vk.get("gpus") or []),
            "error": vk.get("error") or "",
        },
        "checkedAt": now_ms(),
    }


def collect_system(force=False):
    now = now_ms()
    with SYS_LOCK:
        if not force and _SYS_CACHE["data"] and now - _SYS_CACHE["at"] < 30000:
            return _SYS_CACHE["data"]
    data = build_system_info()
    with SYS_LOCK:
        _SYS_CACHE.update(at=now, data=data)
    return data


# ----------------------------------------------------------------------------
# HTTP 服务
# ----------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "BreezeUpscale/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _path(self):
        p = urllib.parse.urlparse(self.path).path
        if p.startswith("/upscale/"):
            p = p[len("/upscale"):]
        elif p == "/upscale":
            p = "/"
        return p.rstrip("/") or "/"

    def _query(self):
        return urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)

    def _body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except Exception:
            length = 0
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            raise ApiError(400, "请求体不是有效的 JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "请求体必须是 JSON 对象")
        return data

    def _handle(self, fn):
        try:
            status, payload = fn()
            self._send(status, payload)
        except ApiError as e:
            self._send(e.status, {"error": e.message})
        except BrokenPipeError:
            pass
        except Exception as e:
            traceback.print_exc()
            try:
                self._send(500, {"error": "服务内部错误：%s" % e})
            except Exception:
                pass

    def do_GET(self):
        def fn():
            p = self._path()
            if p == "/" or p == "/health":
                return 200, {"ok": True, "service": "breeze-upscale", "time": now_ms()}
            if p == "/state":
                return 200, public_state()
            if p == "/system":
                qs = self._query()
                force = any(v in ("1", "true", "yes") for v in qs.get("refresh", []))
                return 200, collect_system(force)
            return 404, {"error": "未知接口：" + p}
        self._handle(fn)

    def do_POST(self):
        def fn():
            p = self._path()
            body = self._body()
            if p == "/config":
                cfg = update_config(body)
                return 200, {"ok": True, "config": cfg}
            if p == "/jobs":
                if "chapters" in body and isinstance(body.get("chapters"), list):
                    chapters_filter = body.get("chapters")
                else:
                    chapters_filter = None
                res = create_job(
                    body.get("source"), body.get("comicId"), body.get("title") or "",
                    force=bool(body.get("force")), chapters_filter=chapters_filter,
                    chapter_from=body.get("chapterFrom"), chapter_to=body.get("chapterTo"),
                    page_from=body.get("pageFrom"), page_to=body.get("pageTo"), auto=False)
                return 200, res
            if p == "/jobs/clear":
                return 200, clear_finished()
            if p == "/reset":
                return 200, reset_state()
            if p == "/forget":
                return 200, forget_comic(body.get("source"), body.get("comicId"))
            m = re.match(r"^/jobs/([^/]+)/(cancel|retry)$", p)
            if m:
                jid, action = m.group(1), m.group(2)
                if action == "cancel":
                    return 200, cancel_job(jid)
                return 200, retry_job(jid)
            return 404, {"error": "未知接口：" + p}
        self._handle(fn)

    def do_DELETE(self):
        def fn():
            p = self._path()
            m = re.match(r"^/jobs/([^/]+)$", p)
            if m:
                return 200, remove_job(m.group(1))
            return 404, {"error": "未知接口：" + p}
        self._handle(fn)


def main():
    load_state()
    threading.Thread(target=worker_loop, name="upscale-worker", daemon=True).start()
    # 不再启动自动扫描线程：批量超分完全由用户在漫画墙 / 本地详情里手动选择范围触发
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    print("[breeze-upscale] listening on :%d, api=%s, downloads=%s" % (PORT, API_BASE, DOWNLOADS_DIR), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
