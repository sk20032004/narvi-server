//! 下载队列与后台 worker。
//!
//! 队列是**内存**队列（服务端进程内的 Tokio 任务 + 有界状态表），职责：
//! 1. 调插件 `getComicDetail` / `getChapter` 拿元数据与分页；
//! 2. **并发**调 `fetchImageBytes` 下载图片（必要时做禁漫反混淆）；
//! 3. 用 [`breeze_core::paths`] 的 canonical 布局原子落盘；
//! 4. 把结果提交到 `UnifiedComicDownload`，并通过 WebSocket 播报进度。
//!
//! 并发分三层，均可用环境变量调节（也能在任务页看到当前配置）：
//! - `BREEZE_DOWNLOAD_TASK_CONCURRENCY`：同时跑几本漫画（默认 2）；
//! - `BREEZE_DOWNLOAD_CHAPTER_CONCURRENCY`：一本漫画内同时跑几话（默认 2）；
//! - `BREEZE_DOWNLOAD_PAGE_CONCURRENCY`：每话同时下载几张图片（默认 8）。
//!
//! 层级上限是硬限制，不会随任务数量膨胀；落盘仍走原子替换且每页路径由
//! 页序号/asset key 预先算好，并发不会互相覆盖。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result, bail};
use breeze_core::paths;
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex, Semaphore, mpsc};

use crate::db::Db;
use crate::db::downloads::{self, ChapterRecord, ComicRecord, PageRecord};
use crate::db::plugins::{self, now_millis};
use crate::events::EventBus;
use crate::services::plugin_runtime::PluginService;

/// 单张图片下载超时。
pub const DEFAULT_IMAGE_TIMEOUT_MS: u64 = 30_000;
/// 每话同时下载的图片数（多线程核心）。
pub const DEFAULT_PAGE_CONCURRENCY: usize = 8;
/// 一本漫画内同时下载的话数。
pub const DEFAULT_CHAPTER_CONCURRENCY: usize = 2;
/// 同时执行的漫画任务数。
pub const DEFAULT_TASK_CONCURRENCY: usize = 2;

/// 从环境变量读并发度，限制在 1..=64，非法值回退默认。
fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|v| *v > 0 && *v <= 64)
        .unwrap_or(default)
}

/// 当前并发配置（任务页展示 + 设置页调节）。
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcurrencyConfig {
    pub page: usize,
    pub chapter: usize,
    pub task: usize,
}

impl ConcurrencyConfig {
    /// 把各字段限制在 1..=64，非法值回退到默认值。
    fn normalized(self) -> Self {
        fn clamp(v: usize, default: usize) -> usize {
            if v > 0 && v <= 64 { v } else { default }
        }
        Self {
            page: clamp(self.page, DEFAULT_PAGE_CONCURRENCY),
            chapter: clamp(self.chapter, DEFAULT_CHAPTER_CONCURRENCY),
            task: clamp(self.task, DEFAULT_TASK_CONCURRENCY),
        }
    }
}

/// 进程内并发配置：环境变量给出首次默认值，用户在设置页调整后即时生效并落库。
/// 用 RwLock（非 tokio）：读极短且不在 .await 跨度内持有，同步锁足够安全。
static CONCURRENCY: OnceLock<RwLock<ConcurrencyConfig>> = OnceLock::new();

fn concurrency_state() -> &'static RwLock<ConcurrencyConfig> {
    CONCURRENCY.get_or_init(|| {
        RwLock::new(ConcurrencyConfig {
            page: env_usize("BREEZE_DOWNLOAD_PAGE_CONCURRENCY", DEFAULT_PAGE_CONCURRENCY),
            chapter: env_usize("BREEZE_DOWNLOAD_CHAPTER_CONCURRENCY", DEFAULT_CHAPTER_CONCURRENCY),
            task: env_usize("BREEZE_DOWNLOAD_TASK_CONCURRENCY", DEFAULT_TASK_CONCURRENCY),
        })
    })
}

/// 读取当前生效的并发配置。
pub fn concurrency_config() -> ConcurrencyConfig {
    *concurrency_state().read().unwrap_or_else(|e| e.into_inner())
}

/// 更新并发配置（即时生效）；持久化由调用方在 `app_meta` 落库。
pub fn set_concurrency_config(config: ConcurrencyConfig) -> ConcurrencyConfig {
    let config = config.normalized();
    *concurrency_state().write().unwrap_or_else(|e| e.into_inner()) = config;
    config
}

/// 启动时从 `app_meta` 恢复并发配置；没有记录或损坏时保持环境变量默认值。
pub fn restore_concurrency_config(db: &Db) -> Result<()> {
    let Some(value) = crate::db::settings::load_concurrency_config(db)? else {
        return Ok(());
    };
    match serde_json::from_value::<ConcurrencyConfig>(value) {
        Ok(config) => {
            set_concurrency_config(config);
            let cfg = concurrency_config();
            tracing::info!(
                page = cfg.page, chapter = cfg.chapter, task = cfg.task,
                "applied persisted download concurrency config"
            );
        }
        Err(error) => tracing::warn!("persisted concurrency config is invalid, ignored: {error}"),
    }
    Ok(())
}

/// 任务状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl TaskStatus {
    pub fn is_active(self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }
}

/// 章节级下载进度（供任务页展开显示「具体哪几章正在下载」）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskChapterView {
    pub key: String,
    pub title: String,
    pub status: TaskStatus,
    pub done_pages: usize,
    pub total_pages: usize,
    pub error: Option<String>,
}

/// 对外的任务视图（**一本漫画 = 一个任务**，章节只是任务内部的进度明细）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub key: String,
    pub source: String,
    pub comic_id: String,
    pub title: String,
    /// 只下载这些章节（空表示全部）。
    pub requested_chapters: Vec<String>,
    /// 章节明细：排队 / 下载中 / 已完成 / 失败。
    pub chapters: Vec<TaskChapterView>,
    pub status: TaskStatus,
    pub done_chapters: usize,
    pub total_chapters: usize,
    pub pages_done: usize,
    pub total_pages: usize,
    pub error: Option<String>,
    pub created_at: i64,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
}

/// 入队请求。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueRequest {
    /// 插件 uuid，同时也是 QJS runtime 名与 `source`。
    #[serde(alias = "uuid", alias = "from", alias = "pluginId")]
    pub source: String,
    #[serde(alias = "comic_id", alias = "id")]
    pub comic_id: String,
    #[serde(default)]
    pub title: Option<String>,
    /// 只下载这些章节 key；空表示全部。
    #[serde(default)]
    pub chapters: Vec<String>,
    /// 强制启用 / 关闭禁漫反混淆（默认按插件身份判断）。
    #[serde(default)]
    pub deobfuscate: Option<bool>,
    #[serde(default)]
    pub image_timeout_ms: Option<u64>,
}

struct TaskState {
    view: TaskView,
    cancel: Arc<AtomicBool>,
    deobfuscate: Option<bool>,
    image_timeout_ms: u64,
}

struct Inner {
    db: Db,
    plugins: Arc<PluginService>,
    events: Arc<EventBus>,
    comics: Arc<crate::services::comic_cache_service::ComicCacheService>,
    root: PathBuf,
    tasks: Mutex<HashMap<String, TaskState>>,
    queue: mpsc::UnboundedSender<String>,
}

/// 下载任务快照在 app_meta 里的键。任务本是内存队列，但已结束的任务持久化一份，
/// 让服务端重启后「下载队列」仍能看到历史完成记录（磁盘上的已下载文件本就持久化）。
const TASKS_SNAPSHOT_KEY: &str = "server.download_tasks";

/// 把当前所有「已结束」任务的视图快照写入 app_meta（活跃任务不落盘，重启后无法续传）。
fn persist_task_views(db: &Db, tasks: &HashMap<String, TaskState>) {
    let mut views: Vec<&TaskView> = tasks
        .values()
        .filter(|state| !state.view.status.is_active())
        .map(|state| &state.view)
        .collect();
    views.sort_by_key(|view| view.created_at);
    let payload = match serde_json::to_string(&views) {
        Ok(text) => text,
        Err(error) => {
            tracing::warn!("serialize download task snapshot failed: {error:#}");
            return;
        }
    };
    if let Err(error) = db.execute(
        "INSERT INTO app_meta (\"key\", \"value\") VALUES (?, ?) \
         ON CONFLICT(\"key\") DO UPDATE SET \"value\" = excluded.\"value\"",
        &[
            Value::String(TASKS_SNAPSHOT_KEY.to_string()),
            Value::String(payload),
        ],
    ) {
        tracing::warn!("persist download task snapshot failed: {error:#}");
    }
}

/// 从 app_meta 恢复已结束的任务快照；活跃任务（重启后无法续传）标记为 cancelled。
fn restore_task_views(db: &Db) -> Vec<TaskView> {
    let row = match db.row(
        "SELECT \"value\" FROM app_meta WHERE \"key\" = ?",
        &[Value::String(TASKS_SNAPSHOT_KEY.to_string())],
    ) {
        Ok(row) => row,
        Err(error) => {
            tracing::warn!("load download task snapshot failed: {error:#}");
            return Vec::new();
        }
    };
    let Some(text) = row.and_then(|r| r.get("value").and_then(Value::as_str).map(str::to_string)) else {
        return Vec::new();
    };
    if text.trim().is_empty() {
        return Vec::new();
    }
    match serde_json::from_str::<Vec<TaskView>>(&text) {
        Ok(views) => views,
        Err(error) => {
            tracing::warn!("parse download task snapshot failed: {error:#}");
            Vec::new()
        }
    }
}

/// 下载服务句柄（clone 廉价）。
#[derive(Clone)]
pub struct DownloadService {
    inner: Arc<Inner>,
}

impl DownloadService {
    /// 创建服务并启动 worker。
    pub fn new(
        db: Db,
        plugins: Arc<PluginService>,
        events: Arc<EventBus>,
        comics: Arc<crate::services::comic_cache_service::ComicCacheService>,
        downloads_root: impl Into<PathBuf>,
    ) -> Self {
        let (queue, receiver) = mpsc::unbounded_channel();
        // 恢复上次运行留下的已结束任务，重启后「下载队列」仍显示历史完成记录。
        let mut restored: HashMap<String, TaskState> = HashMap::new();
        for mut view in restore_task_views(&db) {
            // 快照里本不该有活跃任务；若遇到（例如异常退出），保守标记为 cancelled。
            if view.status.is_active() {
                view.status = TaskStatus::Cancelled;
                view.finished_at = Some(view.finished_at.unwrap_or_else(now_millis));
            }
            restored.insert(
                view.key.clone(),
                TaskState {
                    view,
                    cancel: Arc::new(AtomicBool::new(false)),
                    deobfuscate: None,
                    image_timeout_ms: DEFAULT_IMAGE_TIMEOUT_MS,
                },
            );
        }
        if !restored.is_empty() {
            tracing::info!(count = restored.len(), "restored finished download tasks from snapshot");
        }
        let inner = Arc::new(Inner {
            db,
            plugins,
            events,
            comics,
            root: downloads_root.into(),
            tasks: Mutex::new(restored),
            queue,
        });
        tokio::spawn(worker_loop(Arc::clone(&inner), receiver));
        Self { inner }
    }

    /// 入队（同一本漫画已在队列 / 运行中时直接返回现有任务）。
    pub async fn submit(&self, request: EnqueueRequest) -> Result<TaskView> {
        let source = request.source.trim().to_string();
        let comic_id = request.comic_id.trim().to_string();
        if source.is_empty() || comic_id.is_empty() {
            bail!("source and comicId are required");
        }
        let info = plugins::get(&self.inner.db, &source)?
            .with_context(|| format!("unknown plugin {source}"))?;
        if info.is_deleted {
            bail!("plugin {source} is deleted");
        }
        if !info.is_enabled {
            bail!("plugin {source} is disabled");
        }

        let key = task_key(&source, &comic_id);
        let mut tasks = self.inner.tasks.lock().await;
        if let Some(existing) = tasks.get_mut(&key) {
            if existing.view.status.is_active() {
                // 仍在排队时 worker 还没读 `view.requestedChapters`，可以把新章节并进去；
                // 已经在跑就不能再改集合（worker 已按旧集合开始执行）。
                let merged = existing.view.status == TaskStatus::Queued
                    && merge_requested_chapters(&mut existing.view, &request.chapters);
                let view = existing.view.clone();
                drop(tasks);
                if merged {
                    self.inner.events.publish("download.task", json!(view));
                }
                return Ok(view);
            }
        }
        let view = TaskView {
            key: key.clone(),
            source: source.clone(),
            comic_id: comic_id.clone(),
            title: request
                .title
                .clone()
                .unwrap_or_else(|| comic_id.clone())
                .trim()
                .to_string(),
            requested_chapters: request.chapters.clone(),
            chapters: Vec::new(),
            status: TaskStatus::Queued,
            done_chapters: 0,
            total_chapters: 0,
            pages_done: 0,
            total_pages: 0,
            error: None,
            created_at: now_millis(),
            started_at: None,
            finished_at: None,
        };
        tasks.insert(
            key.clone(),
            TaskState {
                view: view.clone(),
                cancel: Arc::new(AtomicBool::new(false)),
                deobfuscate: request.deobfuscate,
                image_timeout_ms: request.image_timeout_ms.unwrap_or(DEFAULT_IMAGE_TIMEOUT_MS),
            },
        );
        drop(tasks);

        self.inner.events.publish("download.task", json!(view));
        let _ = self.inner.queue.send(key);
        Ok(view)
    }

    pub async fn list(&self) -> Vec<TaskView> {
        let tasks = self.inner.tasks.lock().await;
        let mut views: Vec<TaskView> = tasks.values().map(|state| state.view.clone()).collect();
        views.sort_by_key(|view| view.created_at);
        views
    }

    pub async fn get(&self, key: &str) -> Option<TaskView> {
        self.inner
            .tasks
            .lock()
            .await
            .get(key)
            .map(|state| state.view.clone())
    }

    /// 请求取消；运行中的任务会在下一处分页检查点退出。
    pub async fn cancel(&self, key: &str) -> Result<TaskView> {
        let mut tasks = self.inner.tasks.lock().await;
        let state = tasks
            .get_mut(key)
            .with_context(|| format!("unknown download task {key}"))?;
        state.cancel.store(true, Ordering::SeqCst);
        if state.view.status == TaskStatus::Queued {
            state.view.status = TaskStatus::Cancelled;
            state.view.finished_at = Some(now_millis());
        }
        let view = state.view.clone();
        persist_task_views(&self.inner.db, &tasks);
        drop(tasks);
        self.inner.events.publish("download.task", json!(view));
        Ok(view)
    }

    /// 重跑一个已结束的任务。
    pub async fn retry(&self, key: &str) -> Result<TaskView> {
        let mut tasks = self.inner.tasks.lock().await;
        let state = tasks
            .get_mut(key)
            .with_context(|| format!("unknown download task {key}"))?;
        if state.view.status.is_active() {
            bail!("download task {key} is still active");
        }
        state.view.status = TaskStatus::Queued;
        state.view.error = None;
        state.view.done_chapters = 0;
        state.view.total_chapters = 0;
        state.view.pages_done = 0;
        state.view.total_pages = 0;
        state.view.chapters.clear();
        state.view.started_at = None;
        state.view.finished_at = None;
        state.cancel = Arc::new(AtomicBool::new(false));
        let view = state.view.clone();
        // 任务重新变为活跃，快照里应移除它（persist 只保留终态任务）。
        persist_task_views(&self.inner.db, &tasks);
        drop(tasks);
        self.inner.events.publish("download.task", json!(view));
        let _ = self.inner.queue.send(key.to_string());
        Ok(view)
    }

    /// 从状态表里移除（不影响磁盘文件）。
    pub async fn remove(&self, key: &str) -> Result<bool> {
        let mut tasks = self.inner.tasks.lock().await;
        let Some(state) = tasks.get(key) else {
            return Ok(false);
        };
        if state.view.status.is_active() {
            bail!("download task {key} is still active; cancel it first");
        }
        tasks.remove(key);
        persist_task_views(&self.inner.db, &tasks);
        Ok(true)
    }
}

/// 把新请求的章节并进**排队中**的任务。
///
/// 只在双方都给出具体章节时合并：任一侧为空表示「整本」，整本天然覆盖
/// 新请求，既不需要裁剪也不会被裁剪。返回是否真的改动了集合。
fn merge_requested_chapters(view: &mut TaskView, requested: &[String]) -> bool {
    if requested.is_empty() || view.requested_chapters.is_empty() {
        return false;
    }
    let mut changed = false;
    for chapter in requested {
        let chapter = chapter.trim();
        if chapter.is_empty() {
            continue;
        }
        if !view.requested_chapters.iter().any(|existing| existing == chapter) {
            view.requested_chapters.push(chapter.to_string());
            changed = true;
        }
    }
    changed
}

/// 任务 key：`{source}:{comicId}`，只保留路径安全字符。
pub fn task_key(source: &str, comic_id: &str) -> String {
    let raw = format!("{}:{}", source.trim(), comic_id.trim());
    raw.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.' | ':') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

async fn worker_loop(inner: Arc<Inner>, mut receiver: mpsc::UnboundedReceiver<String>) {
    let slots = Arc::new(Semaphore::new(concurrency_config().task));
    while let Some(key) = receiver.recv().await {
        let inner = Arc::clone(&inner);
        let slots = Arc::clone(&slots);
        // 每个漫画任务一个 Tokio 任务，信号量限制同时在跑的漫画数；
        // 排队中的任务仍可被用户取消（cancel() 会把状态直接改成 Cancelled）。
        tokio::spawn(async move {
            let Ok(_permit) = slots.acquire().await else {
                return;
            };
            let Some((view, cancel)) = ({
                let mut tasks = inner.tasks.lock().await;
                let Some(state) = tasks.get_mut(&key) else {
                    return;
                };
                if state.view.status != TaskStatus::Queued {
                    return;
                }
                state.view.status = TaskStatus::Running;
                state.view.started_at = Some(now_millis());
                Some((state.view.clone(), Arc::clone(&state.cancel)))
            }) else {
                return;
            };
            inner.events.publish("download.task", json!(view));

            let outcome = run_task(Arc::clone(&inner), key.clone(), Arc::clone(&cancel)).await;
            let mut tasks = inner.tasks.lock().await;
            let Some(state) = tasks.get_mut(&key) else {
                return;
            };
            state.view.finished_at = Some(now_millis());
            match outcome {
                Ok(()) if cancel.load(Ordering::SeqCst) => {
                    state.view.status = TaskStatus::Cancelled;
                }
                Ok(()) => {
                    state.view.status = TaskStatus::Completed;
                    state.view.error = None;
                }
                Err(error) if cancel.load(Ordering::SeqCst) => {
                    state.view.status = TaskStatus::Cancelled;
                    state.view.error = None;
                    tracing::debug!("download task {key} cancelled: {error:#}");
                }
                Err(error) => {
                    state.view.status = TaskStatus::Failed;
                    state.view.error = Some(format!("{error:#}"));
                    tracing::warn!("download task {key} failed: {error:#}");
                }
            }
            let view = state.view.clone();
            // 任务已进入终态：持久化一份，重启后仍能在下载队列看到历史记录。
            persist_task_views(&inner.db, &tasks);
            drop(tasks);
            inner.events.publish("download.task", json!(view));
        });
    }
}

impl Inner {
    /// 初始化章节明细（章节总数已知、每话页数待 getChapter 返回后补齐）。
    async fn set_chapters(&self, key: &str, targets: &[ChapterRecord]) {
        let view = {
            let mut tasks = self.tasks.lock().await;
            let Some(state) = tasks.get_mut(key) else {
                return;
            };
            state.view.total_chapters = targets.len();
            state.view.done_chapters = 0;
            state.view.pages_done = 0;
            state.view.total_pages = 0;
            state.view.chapters = targets
                .iter()
                .map(|chapter| TaskChapterView {
                    key: chapter.key.clone(),
                    title: chapter.title.clone(),
                    status: TaskStatus::Queued,
                    done_pages: 0,
                    total_pages: 0,
                    error: None,
                })
                .collect();
            state.view.clone()
        };
        self.events.publish("download.progress", json!(view));
    }

    /// 某话开始下载：补齐该话总页数，并累加任务总页数。
    async fn start_chapter(&self, key: &str, index: usize, total_pages: usize) {
        let view = {
            let mut tasks = self.tasks.lock().await;
            let Some(state) = tasks.get_mut(key) else {
                return;
            };
            let Some(chapter) = state.view.chapters.get_mut(index) else {
                return;
            };
            chapter.status = TaskStatus::Running;
            chapter.total_pages = total_pages;
            state.view.total_pages = state
                .view
                .chapters
                .iter()
                .map(|chapter| chapter.total_pages)
                .sum();
            state.view.clone()
        };
        self.events.publish("download.progress", json!(view));
    }

    /// 一张图片完成：同时更新任务总进度与该话进度。
    async fn add_page(&self, key: &str, index: usize) {
        let view = {
            let mut tasks = self.tasks.lock().await;
            let Some(state) = tasks.get_mut(key) else {
                return;
            };
            state.view.pages_done += 1;
            if let Some(chapter) = state.view.chapters.get_mut(index) {
                chapter.done_pages += 1;
            }
            state.view.clone()
        };
        self.events.publish("download.progress", json!(view));
    }

    /// 一话结束（成功或失败）：记入已完成话数并同步章节状态。
    async fn finish_chapter(
        &self,
        key: &str,
        index: usize,
        status: TaskStatus,
        error: Option<String>,
    ) {
        let view = {
            let mut tasks = self.tasks.lock().await;
            let Some(state) = tasks.get_mut(key) else {
                return;
            };
            if let Some(chapter) = state.view.chapters.get_mut(index) {
                chapter.status = status;
                chapter.error = error;
                if status == TaskStatus::Completed {
                    chapter.done_pages = chapter.total_pages;
                }
            }
            state.view.done_chapters += 1;
            state.view.clone()
        };
        self.events.publish("download.progress", json!(view));
    }
}

/// 执行一本漫画的下载：章节并发 + 章节内图片并发。
async fn run_task(inner: Arc<Inner>, key: String, cancel: Arc<AtomicBool>) -> Result<()> {
    let (source, comic_id, requested_chapters, deobfuscate, timeout_ms) = {
        let tasks = inner.tasks.lock().await;
        let state = tasks
            .get(&key)
            .with_context(|| format!("unknown download task {key}"))?;
        (
            state.view.source.clone(),
            state.view.comic_id.clone(),
            state.view.requested_chapters.clone(),
            state.deobfuscate,
            state.image_timeout_ms,
        )
    };
    let deobfuscate =
        deobfuscate.unwrap_or_else(|| plugin_wants_deobfuscation(&inner.plugins, &source));

    // 1) 详情
    let detail = inner
        .plugins
        .call_json(
            &source,
            &source,
            "getComicDetail",
            &json!({ "comicId": comic_id, "extern": {} }),
            "",
        )
        .await
        .context("getComicDetail failed")?;
    let detail_data = detail
        .get("data")
        .cloned()
        .unwrap_or_else(|| detail.clone());

    let mut record = downloads::get(&inner.db, &source, &comic_id)?
        .unwrap_or_else(|| ComicRecord::new(&source, &comic_id, &comic_id));
    apply_detail(&mut record, &detail_data);
    record.detail = detail.clone();
    // 一本漫画一个以漫画名命名的文件夹；重名不同漫画自动加短哈希区分
    let comic_root = named_comic_root(
        &inner.root,
        &source,
        &comic_id,
        &record.title,
        &record.storage_root,
    )?;
    record.storage_root = comic_root.to_string_lossy().to_string();

    // 2) 章节选择
    let available = extract_chapters(&detail_data);
    if available.is_empty() {
        bail!("plugin {source} returned no chapters for {comic_id}");
    }

    // 写入服务端详情缓存：漫画墙（已下载）加入时即缓存，三端可读同一份。
    {
        let detail_json = detail_data.to_string();
        let cover = match &record.cover {
            Value::String(s) => s.clone(),
            Value::Object(m) => m
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            _ => String::new(),
        };
        if let Err(error) = inner.comics.upsert(
            &source,
            &comic_id,
            &record.title,
            &cover,
            &detail_json,
            available.len(),
        ) {
            tracing::warn!("cache comic detail {source}/{comic_id} failed: {error:#}");
        }
    }
    let targets: Vec<ChapterRecord> = if requested_chapters.is_empty() {
        available
    } else {
        requested_chapters
            .iter()
            .filter_map(|wanted| {
                available
                    .iter()
                    .find(|chapter| &chapter.key == wanted)
                    .cloned()
                    .or_else(|| {
                        // 允许按 order 选择
                        wanted
                            .parse::<i64>()
                            .ok()
                            .and_then(|order| {
                                available.iter().find(|chapter| chapter.order == order)
                            })
                            .cloned()
                    })
            })
            .collect()
    };
    if targets.is_empty() {
        bail!("none of the requested chapters exist in {comic_id}");
    }

    inner.set_chapters(&key, &targets).await;

    // 3) 并发下载各章节（buffer_unordered 限流，结果按原顺序合并）
    let cfg = concurrency_config();
    let mut chapter_stream = stream::iter(
        targets
            .iter()
            .cloned()
            .enumerate()
            .map(|(index, chapter)| {
        let inner = Arc::clone(&inner);
        let key = key.clone();
        let cancel = Arc::clone(&cancel);
        let source = source.clone();
        let comic_id = comic_id.clone();
        let comic_root = comic_root.clone();
        // chapter 已是 owned（见上方 .cloned()），无需再 clone 引用
        async move {
            let result = download_chapter(
                Arc::clone(&inner),
                &key,
                &source,
                &comic_id,
                &chapter,
                &comic_root,
                timeout_ms,
                deobfuscate,
                index,
                cfg.page,
                &cancel,
            )
            .await;
            (index, result)
        }
    }))
    .buffer_unordered(cfg.chapter);
    futures_util::pin_mut!(chapter_stream);

    let mut results: Vec<Option<ChapterRecord>> = vec![None; targets.len()];
    let mut first_error: Option<anyhow::Error> = None;
    while let Some((index, result)) = chapter_stream.next().await {
        match result {
            Ok(stored) => {
                results[index] = Some(stored);
                inner
                    .finish_chapter(&key, index, TaskStatus::Completed, None)
                    .await;
                tracing::info!(
                    "download {key}: chapter {}/{} done ({})",
                    index + 1,
                    targets.len(),
                    targets[index].key
                );
            }
            Err(error) => {
                inner
                    .finish_chapter(
                        &key,
                        index,
                        TaskStatus::Failed,
                        Some(format!("{error:#}")),
                    )
                    .await;
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
    }

    // 结果按章节顺序合并，数据库里的章节顺序与详情页一致
    for stored in results.into_iter().flatten() {
        merge_chapter(&mut record.chapters, stored);
    }
    downloads::upsert(&inner.db, &record)?;

    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(error) = first_error {
        return Err(error.context(format!("download {key} has failed chapters")));
    }

    // 4) 收尾提交
    record.downloaded_at = now_millis();
    record.updated_at = now_millis();
    downloads::upsert(&inner.db, &record)?;
    Ok(())
}

/// 下载一话：先取分页，再按 `page_concurrency` 并发下载图片。
async fn download_chapter(
    inner: Arc<Inner>,
    key: &str,
    source: &str,
    comic_id: &str,
    chapter: &ChapterRecord,
    comic_root: &Path,
    timeout_ms: u64,
    deobfuscate: bool,
    index: usize,
    page_concurrency: usize,
    cancel: &Arc<AtomicBool>,
) -> Result<ChapterRecord> {
    if cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    let pages = inner
        .fetch_chapter_pages(source, comic_id, &chapter.key)
        .await
        .with_context(|| format!("chapter {} failed", chapter.key))?;
    inner.start_chapter(key, index, pages.len()).await;

    // 预先按页序算好 asset key（重复时加页序号前缀），并发落盘也不会互相覆盖
    let mut asset_keys: Vec<String> = Vec::with_capacity(pages.len());
    let mut jobs: Vec<Option<(usize, String, String, String)>> = Vec::with_capacity(pages.len());
    for (page_index, page) in pages.iter().enumerate() {
        let url = page.url.trim().to_string();
        if url.is_empty() {
            jobs.push(None);
            continue;
        }
        let base_key = page.resolved_asset_key().trim();
        let base_key = if base_key.is_empty() {
            url.clone()
        } else {
            base_key.to_string()
        };
        let asset_key = if asset_keys.iter().any(|used| used == &base_key) {
            format!("{page_index}-{base_key}")
        } else {
            base_key
        };
        asset_keys.push(asset_key.clone());
        jobs.push(Some((page_index, url, page.path.clone(), asset_key)));
    }

    let chapter_key = chapter.key.clone();
    let jobs_stream = stream::iter(jobs.into_iter().flatten().map(
        |(page_index, url, path, asset_key)| {
            let inner = Arc::clone(&inner);
            let key = key.to_string();
            let cancel = Arc::clone(cancel);
            let source = source.to_string();
            let chapter_key = chapter_key.clone();
            let comic_root = comic_root.to_path_buf();
            async move {
                let page = download_page(
                    Arc::clone(&inner),
                    &source,
                    &chapter_key,
                    &comic_root,
                    timeout_ms,
                    deobfuscate,
                    page_index,
                    url,
                    path,
                    asset_key,
                    &cancel,
                )
                .await?;
                inner.add_page(&key, index).await;
                Ok::<_, anyhow::Error>((page_index, page))
            }
        },
    ))
    .buffer_unordered(page_concurrency);
    futures_util::pin_mut!(jobs_stream);

    let mut stored_pages: Vec<Option<PageRecord>> = vec![None; pages.len()];
    while let Some(result) = jobs_stream.next().await {
        let (page_index, page) = result?;
        stored_pages[page_index] = Some(page);
    }

    Ok(ChapterRecord {
        key: chapter.key.clone(),
        title: chapter.title.clone(),
        order: chapter.order,
        pages: stored_pages.into_iter().flatten().collect(),
    })
}

/// 下载单张图片并原子落盘（并发安全：每张图路径由 asset key 唯一决定）。
#[allow(clippy::too_many_arguments)]
async fn download_page(
    inner: Arc<Inner>,
    source: &str,
    chapter_key: &str,
    comic_root: &Path,
    timeout_ms: u64,
    deobfuscate: bool,
    page_index: usize,
    url: String,
    path: String,
    asset_key: String,
    cancel: &AtomicBool,
) -> Result<PageRecord> {
    if cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    // 禁漫切图混淆按章节 ID 计算切块数量；chapter.key 即章节 ID
    let chapter_id = chapter_key.trim().parse::<i32>().unwrap_or(0);
    let image = inner
        .plugins
        .fetch_image(source, source, &url, timeout_ms, deobfuscate, chapter_id, "")
        .await?;
    if image.status_code.is_some_and(|code| code >= 400) || image.bytes.is_empty() {
        bail!(
            "image {url} failed (status={:?}, bytes={})",
            image.status_code,
            image.bytes.len()
        );
    }
    // 新布局：<漫画名>/f_<hash(章节)>/f_<hash(图片名)>
    let target = comic_root
        .join(paths::encode_path(chapter_key.trim()))
        .join(paths::encode_path(&paths::normalize_stored_asset_path(&asset_key)?));
    paths::ensure_within_root(&inner.root, &target)?;
    paths::write_bytes_atomically(&target, &image.bytes)?;
    let asset = relative_asset_path(&inner.root, &target);
    Ok(PageRecord {
        index: page_index as u32,
        url,
        path,
        asset,
        asset_key,
    })
}

impl Inner {
    async fn fetch_chapter_pages(
        &self,
        source: &str,
        comic_id: &str,
        chapter_id: &str,
    ) -> Result<Vec<PageRecord>> {
        let response = self
            .plugins
            .call_json(
                source,
                source,
                "getChapter",
                &json!({ "comicId": comic_id, "chapterId": chapter_id, "extern": {} }),
                "",
            )
            .await?;
        Ok(extract_pages(&response))
    }
}

fn plugin_wants_deobfuscation(plugins: &PluginService, source: &str) -> bool {
    if source == breeze_core::builtin_plugins::JM_PLUGIN_UUID {
        return true;
    }
    let Ok(info) = plugins.plugin_info(source) else {
        return false;
    };
    ["isJm", "isJM", "deobfuscate"]
        .iter()
        .any(|key| info.get(*key).and_then(Value::as_bool).unwrap_or(false))
}

/// 把插件详情里的 `normal.comicInfo` 搬到记录上。
fn apply_detail(record: &mut ComicRecord, detail: &Value) {
    let normal = detail.get("normal").unwrap_or(detail);
    let Some(info) = normal.get("comicInfo").and_then(Value::as_object) else {
        return;
    };
    if let Some(title) = info.get("title").and_then(Value::as_str) {
        if !title.trim().is_empty() {
            record.title = title.trim().to_string();
        }
    }
    if let Some(description) = info.get("description").and_then(Value::as_str) {
        record.description = description.to_string();
    }
    if let Some(cover) = info.get("cover").or_else(|| info.get("image")) {
        record.cover = cover.clone();
    }
    if let Some(creator) = info.get("creator") {
        record.creator = creator.clone();
    }
    if let Some(title_meta) = info.get("titleMeta") {
        record.title_meta = title_meta.clone();
    }
    if let Some(metadata) = info.get("metadata") {
        record.metadata = metadata.clone();
    }
    record.total_views = int_field(normal, "totalViews");
    record.total_likes = int_field(normal, "totalLikes");
    record.total_comments = int_field(normal, "totalComments");
    record.is_favourite = bool_field(normal, "isFavourite");
    record.is_liked = bool_field(normal, "isLiked");
    record.allow_comment = bool_field(normal, "allowComments");
    record.allow_like = bool_field(normal, "allowLike");
    record.allow_favorite = bool_field(normal, "allowCollected");
    record.allow_download = bool_field(normal, "allowDownload");
}

/// 从详情里取章节列表：兼容 `normal.eps` / `eps` / `chapters`。
fn extract_chapters(detail: &Value) -> Vec<ChapterRecord> {
    let normal = detail.get("normal").unwrap_or(detail);
    let candidates = [
        normal.get("eps"),
        normal.get("chapters"),
        detail.get("eps"),
        detail.get("chapters"),
    ];
    for candidate in candidates.into_iter().flatten() {
        let Some(items) = candidate.as_array() else {
            continue;
        };
        let chapters: Vec<ChapterRecord> = items
            .iter()
            .filter_map(|item| {
                let map = item.as_object()?;
                let key = string_of(map, &["id", "epId", "chapterId", "logicalKey"])?;
                if key.is_empty() {
                    return None;
                }
                Some(ChapterRecord {
                    key,
                    title: string_of(map, &["name", "title", "epName"]).unwrap_or_default(),
                    order: map.get("order").and_then(Value::as_i64).unwrap_or_default(),
                    pages: Vec::new(),
                })
            })
            .collect();
        if !chapters.is_empty() {
            return chapters;
        }
    }
    Vec::new()
}

/// 从 `getChapter` 响应里取分页。
fn extract_pages(response: &Value) -> Vec<PageRecord> {
    let data = response.get("data").unwrap_or(response);
    let chapter = data
        .get("chapter")
        .or_else(|| response.get("chapter"))
        .unwrap_or(data);
    let pages = chapter
        .get("pages")
        .or_else(|| chapter.get("docs"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    pages
        .into_iter()
        .enumerate()
        .filter_map(|(index, page)| {
            let map = page.as_object()?;
            let url = string_of(map, &["url", "fileServer", "src"]).unwrap_or_default();
            let path = string_of(map, &["path", "name", "id"]).unwrap_or_default();
            Some(PageRecord {
                index: index as u32,
                url,
                path,
                asset: String::new(),
                asset_key: String::new(),
            })
        })
        .collect()
}

fn string_of(map: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| map.get(*key).and_then(Value::as_str))
        .map(str::to_string)
}

fn int_field(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or_default()
}

fn bool_field(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or_default()
}

fn merge_chapter(chapters: &mut Vec<ChapterRecord>, chapter: ChapterRecord) {
    match chapters.iter_mut().find(|item| item.key == chapter.key) {
        Some(existing) => *existing = chapter,
        None => chapters.push(chapter),
    }
}

/** 目录标记文件：记录归属，避免同名漫画互相覆盖。 */
fn marker_path(dir: &Path) -> PathBuf {
    dir.join(".breeze-comic.json")
}

fn marker_key(dir: &Path) -> Option<String> {
    let txt = std::fs::read_to_string(marker_path(dir)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&txt).ok()?;
    v.get("uniqueKey")
        .and_then(|x| x.as_str())
        .map(str::to_string)
}

fn write_marker(dir: &Path, source: &str, comic_id: &str, title: &str) -> Result<()> {
    let body = json!({
        "uniqueKey": format!("{}:{}", source.trim(), comic_id.trim()),
        "title": title.trim(),
    })
    .to_string();
    paths::write_bytes_atomically(&marker_path(dir), body.as_bytes())
}

/** 决定漫画目录：优先复用记录中已有的 storage_root；否则用清洗后的漫画名，
 *  若该目录已被别的漫画占用则追加短哈希。 */
fn named_comic_root(
    root: &Path,
    source: &str,
    comic_id: &str,
    title: &str,
    previous: &str,
) -> Result<PathBuf> {
    if !previous.trim().is_empty() {
        let existing = PathBuf::from(previous.trim());
        if paths::is_within_root(root, &existing) && existing.is_dir() {
            write_marker(&existing, source, comic_id, title)?;
            return Ok(existing);
        }
    }
    let unique = format!("{}:{}", source.trim(), comic_id.trim());
    let base = paths::named_comic_dir(root, title, comic_id);
    let mut dir = base.clone();
    if dir.exists() && marker_key(&dir).as_deref() != Some(unique.as_str()) {
        let suffix: String = paths::encode_path(&unique)[2..].chars().take(8).collect();
        let name = base.file_name().unwrap_or_default().to_string_lossy();
        dir = base.with_file_name(format!("{name}_{suffix}"));
    }
    std::fs::create_dir_all(&dir)
        .map_err(|err| anyhow::anyhow!("failed to create {}: {err}", dir.display()))?;
    write_marker(&dir, source, comic_id, title)?;
    Ok(dir)
}

fn relative_asset_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queued_view(chapters: &[&str]) -> TaskView {
        TaskView {
            key: "breeze:c1".to_string(),
            source: "breeze".to_string(),
            comic_id: "c1".to_string(),
            title: "测试漫画".to_string(),
            requested_chapters: chapters.iter().map(|s| s.to_string()).collect(),
            chapters: Vec::new(),
            status: TaskStatus::Queued,
            done_chapters: 0,
            total_chapters: 0,
            pages_done: 0,
            total_pages: 0,
            error: None,
            created_at: 0,
            started_at: None,
            finished_at: None,
        }
    }

    #[test]
    fn merges_new_chapters_into_queued_task() {
        let mut view = queued_view(&["ep1"]);
        assert!(merge_requested_chapters(&mut view, &["ep2".to_string()]));
        assert_eq!(
            view.requested_chapters,
            vec!["ep1".to_string(), "ep2".to_string()]
        );
        // 重复请求不再改动
        assert!(!merge_requested_chapters(&mut view, &["ep2".to_string()]));
        assert_eq!(view.requested_chapters.len(), 2);
    }

    #[test]
    fn whole_comic_requests_are_never_trimmed_or_merged() {
        // 任务是「整本」：新请求的章节被整本覆盖，不追加。
        let mut whole = queued_view(&[]);
        assert!(!merge_requested_chapters(&mut whole, &["ep1".to_string()]));
        assert!(whole.requested_chapters.is_empty());

        // 新请求是「整本」：不能把已有集合当成更具体的集合。
        let mut explicit = queued_view(&["ep1"]);
        assert!(!merge_requested_chapters(&mut explicit, &[]));
        assert_eq!(explicit.requested_chapters, vec!["ep1".to_string()]);
    }

    #[test]
    fn task_key_is_route_safe() {
        assert_eq!(task_key("bika", "comic-1"), "bika:comic-1");
        assert_eq!(task_key("a/b", "c d"), "a_b:c_d");
    }

    #[test]
    fn extracts_chapters_from_normal_eps() {
        let detail = json!({
            "normal": {
                "eps": [
                    {"id": "ep1", "name": "First", "order": 1},
                    {"epId": "ep2", "epName": "Second", "order": 2}
                ]
            }
        });
        let chapters = extract_chapters(&detail);
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].key, "ep1");
        assert_eq!(chapters[1].title, "Second");
    }

    #[test]
    fn extracts_pages_from_chapter_envelope() {
        let response = json!({
            "data": {"chapter": {"pages": [
                {"url": "https://x/1.jpg", "path": "1.jpg"},
                {"url": "https://x/2.jpg"}
            ]}}
        });
        let pages = extract_pages(&response);
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].url, "https://x/1.jpg");
        assert_eq!(pages[1].index, 1);
    }

    #[test]
    fn merges_chapters_by_key() {
        let mut chapters = vec![ChapterRecord {
            key: "a".to_string(),
            title: "old".to_string(),
            order: 1,
            pages: Vec::new(),
        }];
        merge_chapter(
            &mut chapters,
            ChapterRecord {
                key: "a".to_string(),
                title: "new".to_string(),
                order: 1,
                pages: Vec::new(),
            },
        );
        assert_eq!(chapters.len(), 1);
        assert_eq!(chapters[0].title, "new");
    }
}
