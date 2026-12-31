//! Per-image metadata storage.
//!
//! Each image has its own JSON file in the metadata directory.
//! Files are read on demand and written atomically (temp file + rename).

use crate::{
    config,
    tags::{self, FAVORITE},
};
use log::{error, info, warn};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
const DEFAULT_FILTER: &str = "bicubic";
const DEFAULT_SATURATION: f32 = 0.5;
const DEFAULT_BRIGHTNESS: i32 = 0;
const DEFAULT_CONTRAST: i32 = 0;
const DEFAULT_DITHER_ALGORITHM: &str = "floyd-steinberg";
const DEFAULT_FIT_MODE: &str = "contain";
const CACHE_VERSION: u32 = 2;
const LEGACY_CACHE_VERSION: u32 = 1;

/// Receipt for the most recent rotation operation, including no-op saves.
/// Kept with the revision so a lost response can be recovered after restart.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PhotoRotationOperation {
    pub id: String,
    pub expected_revision: u64,
    pub rotation_degrees: u16,
    pub revision: u64,
}

/// Metadata stored for each image.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageMetadata {
    /// Whether `tags` has the favorite tag, for servers older than tags, which
    /// read and write only this field. `set_tags` keeps it in step.
    #[serde(default)]
    favorite: bool,
    /// Normalized and sorted as in `tags.rs`.
    #[serde(default)]
    tags: Vec<String>,
    /// An original/cache upload has not yet committed its final display pixels.
    #[serde(default)]
    pub processing_pending: bool,
    /// Identifies the cache upload that committed the current adjustments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_operation_id: Option<String>,
    #[serde(default = "default_filter")]
    pub filter: String,
    #[serde(default = "default_saturation")]
    pub saturation: f32,
    #[serde(default = "default_brightness")]
    pub brightness: i32,
    #[serde(default = "default_contrast")]
    pub contrast: i32,
    #[serde(default = "default_dither_algorithm")]
    pub dither_algorithm: String,
    #[serde(default = "default_fit_mode")]
    pub fit_mode: String,
    #[serde(default = "default_cache_version")]
    pub cache_version: u32,
    #[serde(default)]
    pub cache_rotation_revision: u64,
    #[serde(default)]
    pub thumb_rotation_revision: u64,
    #[serde(default)]
    pub dither_rotation_revision: u64,
    #[serde(default)]
    pub photo_rotation_degrees: u16,
    #[serde(default)]
    pub photo_rotation_revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo_rotation_operation: Option<PhotoRotationOperation>,
    #[serde(default)]
    pub cache_photo_revision: u64,
    #[serde(default)]
    pub thumb_photo_revision: u64,
    #[serde(default)]
    pub dither_photo_revision: u64,
}

fn default_filter() -> String {
    DEFAULT_FILTER.to_string()
}

fn default_saturation() -> f32 {
    DEFAULT_SATURATION
}

fn default_brightness() -> i32 {
    DEFAULT_BRIGHTNESS
}

fn default_contrast() -> i32 {
    DEFAULT_CONTRAST
}

fn default_dither_algorithm() -> String {
    DEFAULT_DITHER_ALGORITHM.to_string()
}

fn default_fit_mode() -> String {
    DEFAULT_FIT_MODE.to_string()
}

fn default_cache_version() -> u32 {
    LEGACY_CACHE_VERSION
}

impl Default for ImageMetadata {
    fn default() -> Self {
        Self {
            favorite: false,
            tags: Vec::new(),
            processing_pending: false,
            cache_operation_id: None,
            filter: DEFAULT_FILTER.to_string(),
            saturation: DEFAULT_SATURATION,
            brightness: DEFAULT_BRIGHTNESS,
            contrast: DEFAULT_CONTRAST,
            dither_algorithm: DEFAULT_DITHER_ALGORITHM.to_string(),
            fit_mode: DEFAULT_FIT_MODE.to_string(),
            cache_version: default_cache_version(),
            cache_rotation_revision: 0,
            thumb_rotation_revision: 0,
            dither_rotation_revision: 0,
            photo_rotation_degrees: 0,
            photo_rotation_revision: 0,
            photo_rotation_operation: None,
            cache_photo_revision: 0,
            thumb_photo_revision: 0,
            dither_photo_revision: 0,
        }
    }
}

impl ImageMetadata {
    pub fn tags(&self) -> &[String] {
        &self.tags
    }

    /// Replaces the tags with ones already normalized and sorted.
    pub fn set_tags(&mut self, tags: Vec<String>) {
        self.favorite = tags.iter().any(|tag| tag == FAVORITE);
        self.tags = tags;
    }
}

/// Legacy metadata format for migration.
#[derive(Debug, Deserialize)]
struct LegacyImageMetadata {
    filter: String,
    #[serde(default)]
    last_dithered_saturation: Option<f32>,
}

/// Ensures the metadata directory exists.
pub fn ensure_metadata_dir() {
    let path = config::metadata_dir();
    if !path.exists() {
        if let Err(e) = fs::create_dir_all(&path) {
            error!("Failed to create metadata directory: {}", e);
        }
    }
}

/// Returns the path to a metadata file for a given image filename.
fn get_metadata_path(filename: &str) -> PathBuf {
    config::metadata_dir().join(format!("{}.json", filename))
}

/// Loads metadata for an image. Returns default if file doesn't exist.
pub fn load_metadata(filename: &str) -> ImageMetadata {
    let path = get_metadata_path(filename);

    if !path.exists() {
        return ImageMetadata::default();
    }

    match fs::read_to_string(&path) {
        Ok(contents) => match parse(&contents) {
            Ok(metadata) => metadata,
            Err(e) => {
                warn!(
                    "Failed to parse metadata for '{}', using defaults: {}",
                    filename, e
                );
                ImageMetadata::default()
            }
        },
        Err(e) => {
            warn!(
                "Failed to read metadata for '{}', using defaults: {}",
                filename, e
            );
            ImageMetadata::default()
        }
    }
}

/// Parses a metadata file, including one saved by a server older than tags.
fn parse(contents: &str) -> serde_json::Result<ImageMetadata> {
    let mut metadata: ImageMetadata = serde_json::from_str(contents)?;
    let mut saved = tags::normalize_saved(std::mem::take(&mut metadata.tags));
    // Older servers keep the favorite tag only in `favorite`, and drop `tags`
    // when they save a photo.
    if saved.is_empty() && metadata.favorite {
        saved.push(FAVORITE.into());
    }
    metadata.set_tags(saved);
    Ok(metadata)
}

/// Saves metadata for an image atomically.
pub fn save_metadata(filename: &str, metadata: &ImageMetadata) {
    if let Err(error) = try_save_metadata(filename, metadata) {
        error!("Could not save metadata for '{}': {}", filename, error);
    }
}

pub fn try_save_metadata(filename: &str, metadata: &ImageMetadata) -> std::io::Result<()> {
    ensure_metadata_dir();

    let path = get_metadata_path(filename);
    let temp_path = path.with_extension("json.tmp");

    match serde_json::to_string_pretty(metadata) {
        Ok(json) => {
            // Write to temp file first.
            if let Err(e) = fs::write(&temp_path, &json) {
                error!("Failed to write temp metadata for '{}': {}", filename, e);
                return Err(e);
            }

            // Atomically rename temp file to target file.
            if let Err(e) = fs::rename(&temp_path, &path) {
                error!("Failed to rename metadata file for '{}': {}", filename, e);
                let _ = fs::remove_file(&temp_path);
                return Err(e);
            }
        }
        Err(e) => {
            error!("Failed to serialize metadata for '{}': {}", filename, e);
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, e));
        }
    }
    Ok(())
}

/// Deletes metadata for an image.
pub fn delete_metadata(filename: &str) {
    let path = get_metadata_path(filename);
    if path.exists() {
        if let Err(e) = fs::remove_file(&path) {
            error!("Failed to delete metadata for '{}': {}", filename, e);
        }
    }
}

/// Validates if a filter name is recognized.
fn is_valid_filter(filter: &str) -> bool {
    matches!(
        filter,
        "bicubic" | "lanczos" | "mitchell" | "bilinear" | "nearest"
    )
}

/// Validates if a dither algorithm is recognized.
fn is_valid_dither_algorithm(algorithm: &str) -> bool {
    matches!(algorithm, "floyd-steinberg" | "atkinson" | "ordered")
}

/// Validates if a fit mode is recognized.
fn is_valid_fit_mode(mode: &str) -> bool {
    matches!(mode, "contain" | "cover")
}

/// Gets the filter preference for an image.
pub fn get_filter_for_image(filename: &str) -> String {
    let metadata = load_metadata(filename);

    if is_valid_filter(&metadata.filter) {
        metadata.filter
    } else {
        warn!(
            "Invalid filter '{}' for '{}', using default",
            metadata.filter, filename
        );
        DEFAULT_FILTER.to_string()
    }
}

/// Saves all settings for an image.
pub fn save_all_settings(
    filename: &str,
    filter: &str,
    fit_mode: &str,
    saturation: f32,
    brightness: i32,
    contrast: i32,
    dither_algorithm: &str,
) {
    let metadata = ImageMetadata {
        filter: filter.to_string(),
        fit_mode: fit_mode.to_string(),
        saturation,
        brightness,
        contrast,
        dither_algorithm: dither_algorithm.to_string(),
        cache_version: CACHE_VERSION,
        ..get_all_metadata(filename)
    };
    save_metadata(filename, &metadata);
}

/// Gets the saturation for an image.
pub fn get_saturation_for_image(filename: &str) -> f32 {
    load_metadata(filename).saturation
}

/// Gets all metadata for an image (for passing to templates).
pub fn get_all_metadata(filename: &str) -> ImageMetadata {
    let mut metadata = load_metadata(filename);

    // Validate and correct invalid values.
    if !is_valid_filter(&metadata.filter) {
        metadata.filter = DEFAULT_FILTER.to_string();
    }
    if !is_valid_dither_algorithm(&metadata.dither_algorithm) {
        metadata.dither_algorithm = DEFAULT_DITHER_ALGORITHM.to_string();
    }
    if !is_valid_fit_mode(&metadata.fit_mode) {
        metadata.fit_mode = DEFAULT_FIT_MODE.to_string();
    }
    if metadata.cache_version == 0 || metadata.cache_version > CACHE_VERSION {
        metadata.cache_version = CACHE_VERSION;
    }

    metadata
}

/// Returns a list of all filenames that have metadata files.
pub fn get_all_filenames() -> Vec<String> {
    let path = config::metadata_dir();
    if !path.exists() {
        return Vec::new();
    }

    match fs::read_dir(&path) {
        Ok(entries) => entries
            .filter_map(|entry| {
                let entry = entry.ok()?;
                let filename = entry.file_name().to_string_lossy().to_string();
                // Strip .json extension to get original filename.
                filename.strip_suffix(".json").map(|s| s.to_string())
            })
            .collect(),
        Err(e) => {
            error!("Failed to read metadata directory: {}", e);
            Vec::new()
        }
    }
}

/// Removes metadata files for images that no longer exist.
/// Returns the number of files removed.
pub fn cleanup_orphaned_metadata(existing_images: &[String]) -> usize {
    let metadata_files = get_all_filenames();
    let mut removed = 0;

    for filename in metadata_files {
        if !existing_images.contains(&filename) {
            delete_metadata(&filename);
            removed += 1;
        }
    }

    if removed > 0 {
        info!("Cleaned up {} orphaned metadata file(s)", removed);
    }

    removed
}

/// Migrates from the legacy single-file metadata format.
/// Called once at startup if the legacy file exists.
pub fn migrate_legacy_metadata() {
    let legacy_path = config::IMAGES_DIR.join("metadata.json");
    if !legacy_path.exists() {
        return;
    }

    // Check if migration already happened (backup exists).
    let backup_path = config::IMAGES_DIR.join("metadata.json.migrated");
    if backup_path.exists() {
        // Migration already done, remove the legacy file if it somehow reappeared.
        warn!("Legacy metadata file exists but migration backup also exists, removing legacy file");
        let _ = fs::remove_file(legacy_path);
        return;
    }

    info!("Migrating legacy metadata.json to per-file format...");

    // Read the legacy file.
    let contents = match fs::read_to_string(&legacy_path) {
        Ok(c) => c,
        Err(e) => {
            error!("Failed to read legacy metadata file: {}", e);
            return;
        }
    };

    // Parse the legacy format.
    let legacy_data: HashMap<String, LegacyImageMetadata> = match serde_json::from_str(&contents) {
        Ok(data) => data,
        Err(e) => {
            error!("Failed to parse legacy metadata file: {}", e);
            return;
        }
    };

    // Ensure metadata directory exists.
    ensure_metadata_dir();

    // Migrate each entry.
    let mut migrated = 0;
    for (filename, legacy) in legacy_data {
        let metadata = ImageMetadata {
            filter: legacy.filter,
            saturation: legacy
                .last_dithered_saturation
                .unwrap_or(DEFAULT_SATURATION),
            brightness: DEFAULT_BRIGHTNESS,
            contrast: DEFAULT_CONTRAST,
            dither_algorithm: DEFAULT_DITHER_ALGORITHM.to_string(),
            fit_mode: DEFAULT_FIT_MODE.to_string(),
            cache_version: default_cache_version(),
            cache_rotation_revision: 0,
            thumb_rotation_revision: 0,
            dither_rotation_revision: 0,
            ..ImageMetadata::default()
        };
        save_metadata(&filename, &metadata);
        migrated += 1;
    }

    // Backup the legacy file.
    if let Err(e) = fs::rename(legacy_path, backup_path) {
        error!("Failed to backup legacy metadata file: {}", e);
    } else {
        info!(
            "Migration complete: {} entries migrated, legacy file backed up",
            migrated
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn favorites_saved_before_tags_become_the_favorite_tag() {
        assert_eq!(parse(r#"{"favorite":true}"#).unwrap().tags(), [FAVORITE]);
        assert!(parse(r#"{"favorite":false}"#).unwrap().tags().is_empty());
        // Older servers read only `favorite`, so saving keeps it in step.
        let mut metadata = parse(r#"{"tags":["beach"]}"#).unwrap();
        assert_eq!(serde_json::to_value(&metadata).unwrap()["favorite"], false);
        metadata.set_tags(vec!["beach".into(), FAVORITE.into()]);
        let saved = serde_json::to_string(&metadata).unwrap();
        let older: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(older["favorite"], true);
        assert_eq!(parse(&saved).unwrap().tags(), ["beach", FAVORITE]);
        // Saved tags are normalized where they meet the rules, and `tags` decides
        // the favorite.
        let edited = parse(r#"{"favorite":false,"tags":["Favorite","a,b"]}"#).unwrap();
        assert_eq!(edited.tags(), ["a,b", FAVORITE]);
        assert!(edited.favorite);
    }
}
