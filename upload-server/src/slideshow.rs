//! A persistent, hours-based slideshow over client-prepared images, showing the
//! photos with any of its tags, or every photo.
//! Lock order: storage -> queue -> image locks -> slideshow state.
use crate::{
    api_error::{failure, Failure},
    browser_access::BrowserWrite,
    config, display_settings,
    flash_queue::{current_time_millis, FlashJob, FlashQueueState},
    image_locks::ImageLocksState,
    orientation,
    storage::StorageLock,
    tags,
};
use rocket::{
    http::Status,
    serde::json::{json, Json, Value},
    State,
};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

pub type SlideshowState = Arc<Mutex<Slideshow>>;
const HOUR_MS: u64 = 3_600_000;
const RETRY_MS: u64 = 60_000;
/// How long a due slideshow waits to scan again after finding nothing ready.
const RESCAN_MS: u64 = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlashSource {
    Manual,
    Automatic,
    Rescue,
    Restore,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Settings {
    pub rotation_enabled: bool,
    pub rotation_interval_hours: u16,
    /// Shows every photo, keeping `rotation_tags` for when this is turned off.
    #[serde(default)]
    pub rotation_all_photos: bool,
    /// Shows the photos with any of these tags, normalized as in `tags.rs`.
    #[serde(default = "default_tags")]
    pub rotation_tags: Vec<String>,
    /// UTC Unix timestamps in milliseconds, matching flash job timestamps.
    pub rotation_anchor_at: u64,
    pub last_rotated_filename: Option<String>,
    pub last_flash_source: Option<FlashSource>,
}

fn default_tags() -> Vec<String> {
    vec![tags::FAVORITE.into()]
}

impl Settings {
    /// Whether the slideshow shows a photo with these tags.
    fn shows(&self, tags: &[String]) -> bool {
        self.rotation_all_photos || tags.iter().any(|tag| self.rotation_tags.contains(tag))
    }
}

/// The slideshow's tags, normalized, or why they can't be used.
fn rotation_tags(tags: &[String]) -> Result<Vec<String>, String> {
    let tags = tags::normalize_all(tags)?;
    if tags.is_empty() || tags.len() > tags::MAX_TAGS {
        return Err(format!("Choose 1–{} slideshow tags", tags::MAX_TAGS));
    }
    Ok(tags)
}

pub struct Slideshow {
    settings: Settings,
    path: PathBuf,
    hour_ms: u64,
    retry_not_before: u64,
    scan_not_before: u64,
    storage_error: Option<String>,
}

impl Slideshow {
    pub fn load(path: PathBuf, now: u64) -> io::Result<Self> {
        let mut settings = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<Settings>(&bytes)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Settings {
                rotation_enabled: false,
                rotation_interval_hours: 24,
                rotation_all_photos: false,
                rotation_tags: default_tags(),
                rotation_anchor_at: now,
                last_rotated_filename: None,
                last_flash_source: None,
            },
            Err(error) => return Err(error),
        };
        if !(1..=168).contains(&settings.rotation_interval_hours) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid slideshow interval",
            ));
        }
        // Unlike the interval, saved tags never stop the server from starting: tag
        // rules can change between releases, and both rootfs slots read this file.
        settings.rotation_tags = tags::normalize_saved(settings.rotation_tags);
        let mut state = Self {
            settings,
            path,
            hour_ms: HOUR_MS,
            retry_not_before: 0,
            scan_not_before: 0,
            storage_error: None,
        };
        // Only debug/test binaries accept acceleration; production always uses hours.
        #[cfg(debug_assertions)]
        if let Some(ms) = std::env::var("INKY_SOUP_TEST_ROTATION_HOUR_MS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|ms| *ms > 0 && *ms <= HOUR_MS)
        {
            state.hour_ms = ms;
        }
        if !state.path.exists() {
            state.commit(state.settings.clone())?;
        }
        Ok(state)
    }

    fn commit(&mut self, settings: Settings) -> io::Result<()> {
        let result = (|| {
            fs::create_dir_all(self.path.parent().ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "Missing settings directory")
            })?)?;
            let temporary = self.path.with_extension("json.tmp");
            fs::write(&temporary, serde_json::to_vec_pretty(&settings)?)?;
            fs::rename(temporary, &self.path)
        })();
        match result {
            Ok(()) => {
                self.settings = settings;
                self.storage_error = None;
                // Any saved change, such as new settings, ends the wait for the
                // next scan.
                self.scan_not_before = 0;
                Ok(())
            }
            Err(error) => {
                self.storage_error = Some(error.to_string());
                Err(error)
            }
        }
    }

    fn configure(&mut self, request: &Configure) -> io::Result<()> {
        let mut settings = self.settings.clone();
        if let Some(enabled) = request.rotation_enabled {
            settings.rotation_enabled = enabled;
        }
        if let Some(hours) = request.rotation_interval_hours {
            if !(1..=168).contains(&hours) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Interval must be 1–168 hours",
                ));
            }
            settings.rotation_interval_hours = hours;
        }
        if let Some(all) = request.rotation_all_photos {
            settings.rotation_all_photos = all;
        }
        if let Some(tags) = &request.rotation_tags {
            settings.rotation_tags = rotation_tags(tags)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
        }
        // Enabling/changing the interval does not manufacture a completion event.
        self.commit(settings)
    }

    /// Ends the wait for the next scan, for a change that can make a photo ready to
    /// show without a saved slideshow change, such as new tags.
    pub fn end_scan_wait(&mut self) {
        self.scan_not_before = 0;
    }

    pub fn content_completed(&mut self, now: u64) -> io::Result<()> {
        let mut settings = self.settings.clone();
        settings.rotation_anchor_at = now;
        self.commit(settings)?;
        self.retry_not_before = 0;
        Ok(())
    }

    pub fn flash_finished(&mut self, job: &FlashJob, success: bool, now: u64) {
        if matches!(job.source, FlashSource::Rescue | FlashSource::Restore) {
            return;
        }
        if !success {
            if job.source == FlashSource::Automatic {
                self.retry_not_before = now.saturating_add(RETRY_MS);
            }
            return;
        }
        let mut settings = self.settings.clone();
        settings.rotation_anchor_at = now;
        settings.last_flash_source = Some(job.source);
        if job.source == FlashSource::Automatic {
            settings.last_rotated_filename = Some(job.filename.clone());
        }
        if let Err(error) = self.commit(settings.clone()) {
            // The panel has already changed: unlike a rejected settings write,
            // this completion cannot be rolled back. Keep it for the next save
            // or configuration retry; storage_error blocks automatic work until
            // that retry persists the completion together with any new settings.
            self.settings = settings;
            log::error!("Display succeeded but slideshow completion could not be saved: {error}");
        }
        self.retry_not_before = 0;
    }

    fn next_due_at(&self) -> u64 {
        self.settings
            .rotation_anchor_at
            .saturating_add(u64::from(self.settings.rotation_interval_hours) * self.hour_ms)
    }

    /// Whether the schedule calls for a display at `now`. A pause can still hold
    /// it back.
    fn is_due(&self, now: u64) -> bool {
        self.settings.rotation_enabled && now >= self.next_due_at()
    }

    /// Why the slideshow is paused, if it is. `photos` holds the counts of matching
    /// and ready photos, or is `None` to check only the pauses that need no scan.
    fn paused_reason(
        &self,
        now: u64,
        editing: bool,
        idle: bool,
        photos: Option<(usize, usize)>,
    ) -> Option<&'static str> {
        if !self.settings.rotation_enabled {
            Some("disabled")
        } else if self.storage_error.is_some() {
            Some("storage_error")
        } else if editing {
            Some("editing")
        } else if !idle {
            Some("display_busy")
        } else if photos.is_some_and(|(matching, _)| matching == 0) {
            Some("no_matching_photos")
        } else if photos.is_some_and(|(_, ready)| ready == 0) {
            Some("needs_processing")
        } else if now < self.retry_not_before {
            Some("retry_backoff")
        } else {
            None
        }
    }
}

fn next_filename<'a>(ready: &'a [String], cursor: Option<&str>) -> Option<&'a str> {
    // The input is sorted; deleting or untagging the cursor still advances lexically.
    ready
        .iter()
        .find(|name| cursor.is_none_or(|cursor| name.as_str() > cursor))
        .or_else(|| ready.first())
        .map(String::as_str)
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Configure {
    rotation_enabled: Option<bool>,
    rotation_interval_hours: Option<u16>,
    rotation_all_photos: Option<bool>,
    rotation_tags: Option<Vec<String>>,
}

type ApiResult = Result<Json<Value>, Failure>;

#[post("/api/settings/slideshow", format = "json", data = "<request>")]
pub async fn configure(
    _origin: BrowserWrite,
    request: Json<Configure>,
    state: &State<SlideshowState>,
) -> ApiResult {
    if request.rotation_enabled.is_none()
        && request.rotation_interval_hours.is_none()
        && request.rotation_all_photos.is_none()
        && request.rotation_tags.is_none()
    {
        return Err(failure(
            Status::BadRequest,
            "Provide rotation_enabled, rotation_interval_hours, rotation_all_photos or rotation_tags",
        ));
    }
    let mut state = state.lock().await;
    state.configure(&request).map_err(|error| {
        failure(
            if error.kind() == io::ErrorKind::InvalidInput {
                Status::BadRequest
            } else {
                Status::InternalServerError
            },
            error,
        )
    })?;
    Ok(Json(json!({"success": true, "settings": state.settings})))
}

#[get("/api/slideshow")]
pub async fn status(
    state: &State<SlideshowState>,
    storage: &State<StorageLock>,
    queue: &State<FlashQueueState>,
    locks: &State<ImageLocksState>,
) -> Json<Value> {
    Json(inspect_or_tick(state, storage, queue, locks, current_time_millis(), false).await)
}

/// Hold all guards through snapshot creation/enqueue so no editor, deletion,
/// orientation change or manual job can slip between the check and the enqueue.
pub(crate) async fn inspect_or_tick(
    state: &SlideshowState,
    storage: &StorageLock,
    queue: &FlashQueueState,
    locks: &ImageLocksState,
    now: u64,
    enqueue: bool,
) -> Value {
    let _storage = storage.lock().await;
    let mut queue = queue.lock().await;
    let locks = locks.lock().await;
    let mut state = state.lock().await;
    let matching: Vec<_> = crate::get_gallery_images()
        .into_iter()
        .filter(|image| state.settings.shows(&image.tags))
        .collect();
    let mut ready: Vec<_> = matching
        .iter()
        .filter(|image| !image.needs_processing)
        .map(|image| image.filename.clone())
        .collect();
    ready.sort();
    let editing = locks.values().any(|lock| lock.expires_at > Instant::now());
    let photos = Some((matching.len(), ready.len()));
    let paused = if queue.rescue.as_ref().is_some_and(|r| r.blocks_slideshow()) {
        Some("rescue")
    } else {
        state.paused_reason(now, editing, queue.is_idle(), photos)
    };
    let next = next_filename(&ready, state.settings.last_rotated_filename.as_deref());
    let mut job_id = None;
    if enqueue && state.is_due(now) && ready.is_empty() {
        state.scan_not_before = now.saturating_add(RESCAN_MS);
    }
    if enqueue && paused.is_none() && state.is_due(now) {
        if let Some(filename) = next {
            match orientation::snapshot_image(&config::dithered_path(filename)) {
                Ok(path) => {
                    job_id = Some(queue.enqueue_with_source(
                        filename.into(),
                        path.to_string_lossy().into_owned(),
                        false,
                        display_settings::load_runtime_settings().rotation_degrees,
                        FlashSource::Automatic,
                    ));
                }
                Err(error) => {
                    log::error!("Could not queue automatic display job: {error}");
                    state.retry_not_before = now.saturating_add(RETRY_MS);
                }
            }
        }
    }
    json!({"settings": state.settings, "next_due_at": state.next_due_at(),
        "paused_reason": if queue.rescue.as_ref().is_some_and(|r| r.blocks_slideshow()) {
            Some("rescue")
        } else { state.paused_reason(now, editing, queue.is_idle(), photos) },
        "last_flash_source": state.settings.last_flash_source, "next_filename": next,
        "matching_count": matching.len(), "ready_count": ready.len(), "queued_job_id": job_id,
        "retry_not_before": state.retry_not_before, "storage_error": state.storage_error})
}

/// One scheduler check. Once rotation is due, it queues the next ready photo
/// unless a pause holds it back, and returns the status. It returns `None`
/// without taking the storage lock or reading the gallery until rotation is due,
/// while rescue, a storage error, an edit lock, a busy queue or the retry backoff
/// holds it back, and for a minute after a due check found nothing ready, unless a
/// saved change or a tag change ends the wait.
pub(crate) async fn tick(
    state: &SlideshowState,
    storage: &StorageLock,
    queue: &FlashQueueState,
    locks: &ImageLocksState,
    now: u64,
) -> Option<Value> {
    {
        // Most checks end here, holding only the slideshow lock.
        let slideshow = state.lock().await;
        if !slideshow.is_due(now) || now < slideshow.scan_not_before {
            return None;
        }
    }
    {
        // Every lock but storage, in order, released before inspect_or_tick takes
        // them all.
        let queue = queue.lock().await;
        let locks = locks.lock().await;
        let editing = locks.values().any(|lock| lock.expires_at > Instant::now());
        let paused = state
            .lock()
            .await
            .paused_reason(now, editing, queue.is_idle(), None);
        if paused.is_some() || queue.rescue.as_ref().is_some_and(|r| r.blocks_slideshow()) {
            return None;
        }
    }
    Some(inspect_or_tick(state, storage, queue, locks, now, true).await)
}

pub fn spawn(
    state: SlideshowState,
    storage: StorageLock,
    queue: FlashQueueState,
    locks: ImageLocksState,
    mut shutdown: rocket::Shutdown,
) {
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown => break,
                _ = tokio::time::sleep(Duration::from_secs(1)) => {
                    tick(&state, &storage, &queue, &locks, current_time_millis()).await;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flash_queue::FlashQueue;

    fn fixture(name: &str) -> (PathBuf, Slideshow) {
        let root =
            std::env::temp_dir().join(format!("inky-slideshow-{name}-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let mut state = Slideshow::load(root.join("settings.json"), 100).unwrap();
        state.hour_ms = HOUR_MS;
        (root, state)
    }

    #[test]
    fn settings_bounds_persistence_and_completion_events() {
        let (root, mut state) = fixture("settings");
        assert!(!state.settings.rotation_enabled);
        assert_eq!(state.settings.rotation_interval_hours, 24);
        for hours in [0, 169, u16::MAX] {
            assert!(state
                .configure(&Configure {
                    rotation_enabled: Some(true),
                    rotation_interval_hours: Some(hours),
                    ..Default::default()
                })
                .is_err());
            assert!(!state.settings.rotation_enabled);
        }
        for hours in [168, 1] {
            state
                .configure(&Configure {
                    rotation_enabled: Some(true),
                    rotation_interval_hours: Some(hours),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(state.settings.rotation_interval_hours, hours);
        }
        assert_eq!(state.settings.rotation_anchor_at, 100);
        assert_eq!(state.next_due_at(), 100 + HOUR_MS);
        let mut queue = FlashQueue::new();
        queue.enqueue_with_source(
            "b.jpg".into(),
            "unused".into(),
            false,
            90,
            FlashSource::Automatic,
        );
        let automatic = queue.get_queued_jobs()[0].clone();
        state.flash_finished(&automatic, false, 200);
        assert_eq!(state.settings.rotation_anchor_at, 100);
        assert_eq!(state.settings.last_rotated_filename, None);
        assert_eq!(
            state.paused_reason(201, false, true, Some((1, 1))),
            Some("retry_backoff")
        );
        assert_eq!(
            state.paused_reason(200 + RETRY_MS, false, true, Some((1, 1))),
            None
        );
        state.flash_finished(&automatic, true, 300);
        assert_eq!(state.settings.rotation_anchor_at, 300);
        assert_eq!(
            state.settings.last_flash_source,
            Some(FlashSource::Automatic)
        );
        assert_eq!(
            state.settings.last_rotated_filename.as_deref(),
            Some("b.jpg")
        );
        queue.enqueue("untagged.jpg".into(), "unused".into(), false, 0);
        let manual = queue.get_queued_jobs()[1].clone();
        state.flash_finished(&manual, false, 400);
        assert_eq!(state.settings.rotation_anchor_at, 300);
        state.flash_finished(&manual, true, 500);
        assert_eq!(state.settings.last_flash_source, Some(FlashSource::Manual));
        assert_eq!(
            state.settings.last_rotated_filename.as_deref(),
            Some("b.jpg")
        );
        state.content_completed(600).unwrap();
        assert_eq!(state.next_due_at(), 600 + HOUR_MS);
        assert_eq!(
            Slideshow::load(state.path.clone(), 999).unwrap().settings,
            state.settings
        );
        state
            .configure(&Configure {
                rotation_enabled: Some(false),
                rotation_interval_hours: None,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(state.settings.rotation_anchor_at, 600);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_persistence_keeps_anchor_and_pauses_until_repaired() {
        let (root, mut state) = fixture("storage");
        state
            .configure(&Configure {
                rotation_enabled: Some(true),
                rotation_interval_hours: None,
                ..Default::default()
            })
            .unwrap();
        let before = state.settings.clone();
        fs::remove_file(&state.path).unwrap();
        fs::create_dir(&state.path).unwrap();
        assert!(state.content_completed(900).is_err());
        assert_eq!(state.settings, before);
        assert_eq!(
            state.paused_reason(1000, false, true, Some((1, 1))),
            Some("storage_error")
        );
        fs::remove_dir(&state.path).unwrap();
        state.content_completed(1100).unwrap();
        assert_eq!(state.paused_reason(1100, false, true, Some((1, 1))), None);
        fs::write(&state.path, b"broken settings").unwrap();
        assert!(Slideshow::load(state.path.clone(), 1200).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn successful_flash_completion_survives_failed_retries_and_settings_recovery() {
        for source in [FlashSource::Automatic, FlashSource::Manual] {
            let (root, mut state) = fixture(&format!("completion-{source:?}"));
            state
                .configure(&Configure {
                    rotation_enabled: Some(true),
                    rotation_interval_hours: Some(1),
                    ..Default::default()
                })
                .unwrap();
            let mut queue = FlashQueue::new();
            queue.enqueue_with_source(
                "previous.png".into(),
                "unused".into(),
                false,
                0,
                FlashSource::Automatic,
            );
            state.flash_finished(&queue.get_queued_jobs()[0], true, 200);
            queue.enqueue_with_source("new.png".into(), "unused".into(), false, 0, source);
            let blocker = state.path.with_extension("json.tmp");
            fs::create_dir(&blocker).unwrap();

            state.flash_finished(&queue.get_queued_jobs()[1], true, 900);
            let completion = state.settings.clone();
            assert_eq!(completion.rotation_anchor_at, 900);
            assert_eq!(completion.last_flash_source, Some(source));
            assert_eq!(
                completion.last_rotated_filename.as_deref(),
                Some(if source == FlashSource::Automatic {
                    "new.png"
                } else {
                    "previous.png"
                })
            );
            assert_eq!(
                state.paused_reason(1000, false, true, Some((2, 2))),
                Some("storage_error")
            );
            // A failed content/settings write must not lose the physical completion
            // or claim that the rejected write changed the interval or timer.
            assert!(state.content_completed(1000).is_err());
            assert!(state
                .configure(&Configure {
                    rotation_enabled: Some(false),
                    rotation_interval_hours: Some(2),
                    ..Default::default()
                })
                .is_err());
            assert_eq!(state.settings, completion);
            let persisted: Settings =
                serde_json::from_slice(&fs::read(&state.path).unwrap()).unwrap();
            assert_eq!(persisted.rotation_anchor_at, 200);

            fs::remove_dir(blocker).unwrap();
            state
                .configure(&Configure {
                    rotation_enabled: None,
                    rotation_interval_hours: Some(2),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(state.settings.rotation_anchor_at, 900);
            assert_eq!(
                state.settings.last_rotated_filename,
                completion.last_rotated_filename
            );
            assert_eq!(state.next_due_at(), 900 + 2 * HOUR_MS);
            assert_eq!(state.paused_reason(1000, false, true, Some((2, 2))), None);
            assert_eq!(
                Slideshow::load(state.path.clone(), 1000).unwrap().settings,
                state.settings
            );
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn settings_choose_photos_by_tag_or_every_photo() {
        let (root, state) = fixture("tags");
        // Settings saved before tags show favorites.
        fs::write(
            &state.path,
            r#"{"rotation_enabled":true,"rotation_interval_hours":2,"rotation_anchor_at":5,
                "last_rotated_filename":null,"last_flash_source":null}"#,
        )
        .unwrap();
        let mut state = Slideshow::load(state.path.clone(), 100).unwrap();
        assert_eq!(state.settings.rotation_tags, [tags::FAVORITE]);
        assert!(!state.settings.rotation_all_photos);
        assert!(state.settings.shows(&[tags::FAVORITE.into()]));
        assert!(!state.settings.shows(&["beach".into()]));
        state
            .configure(&Configure {
                rotation_tags: Some(vec!["Beach".into(), " KIDS".into()]),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(state.settings.rotation_tags, ["beach", "kids"]);
        assert!(state
            .settings
            .shows(&["kids".into(), tags::FAVORITE.into()]));
        assert!(!state.settings.shows(&[tags::FAVORITE.into()]));
        // Every photo is shown, tagged or not, and the tags are kept.
        state
            .configure(&Configure {
                rotation_all_photos: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert!(state.settings.shows(&[]));
        assert_eq!(state.settings.rotation_tags, ["beach", "kids"]);
        let most: Vec<_> = (0..tags::MAX_TAGS).map(|n| format!("{n:02}")).collect();
        state
            .configure(&Configure {
                rotation_tags: Some(most.clone()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(state.settings.rotation_tags, most);
        let too_many = [most, vec!["new".into()]].concat();
        for invalid in [vec![], vec!["a,b".into()], too_many] {
            assert!(state
                .configure(&Configure {
                    rotation_tags: Some(invalid),
                    ..Default::default()
                })
                .is_err());
        }
        assert_eq!(
            Slideshow::load(state.path.clone(), 999).unwrap().settings,
            state.settings
        );
        // Saved tags are normalized where they meet the rules, and kept otherwise.
        let mut settings = state.settings.clone();
        settings.rotation_tags = vec!["Beach".into(), "a,b".into(), " beach ".into()];
        fs::write(&state.path, serde_json::to_vec(&settings).unwrap()).unwrap();
        let state = Slideshow::load(state.path.clone(), 999).unwrap();
        assert_eq!(state.settings.rotation_tags, ["a,b", "beach"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pause_reasons_and_round_robin_survive_a_removed_cursor() {
        let (root, mut state) = fixture("pauses");
        assert_eq!(
            state.paused_reason(100, false, true, Some((1, 1))),
            Some("disabled")
        );
        state
            .configure(&Configure {
                rotation_enabled: Some(true),
                rotation_interval_hours: None,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            state.paused_reason(100, true, true, Some((1, 1))),
            Some("editing")
        );
        assert_eq!(
            state.paused_reason(100, false, false, Some((1, 1))),
            Some("display_busy")
        );
        assert_eq!(
            state.paused_reason(100, false, true, Some((0, 0))),
            Some("no_matching_photos")
        );
        assert_eq!(
            state.paused_reason(100, false, true, Some((1, 0))),
            Some("needs_processing")
        );
        // Before a scan, the photos can't pause it.
        assert_eq!(state.paused_reason(100, false, true, None), None);
        let ready = vec!["a.jpg".into(), "c.jpg".into()];
        for (cursor, expected) in [
            (None, "a.jpg"),
            (Some("a.jpg"), "c.jpg"),
            (Some("b.jpg"), "c.jpg"),
            (Some("c.jpg"), "a.jpg"),
        ] {
            assert_eq!(next_filename(&ready, cursor), Some(expected));
        }
        assert_eq!(next_filename(&[], Some("a.jpg")), None);
        fs::remove_dir_all(root).unwrap();
    }
}
