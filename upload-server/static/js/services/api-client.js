/**
 * API client for communicating with the server.
 * All fetch() calls are centralized here.
 */

import { getCurrentPhotoRevision, getDisplayConfig as cachedDisplayConfig } from '../core/state.js';

/**
 * Read a JSON response, or throw the server's explanation of a failure.
 * @param {Response} response - The server response.
 * @param {string} failure - What failed, for a failure that has no explanation.
 * @returns {Promise<Object>} The response body.
 */
async function readJson(response, failure) {
  if (response.ok) {
    return response.json();
  }
  // The server explains failures in JSON; a proxy or a dropped connection may not.
  const result = await response.json().catch(() => ({}));
  const error = new Error(result.message || `${failure}: ${response.statusText}`);
  error.status = response.status;
  throw error;
}

/**
 * Fetch display configuration from the server.
 * Returns dimensions for the connected Inky Impression display.
 * @returns {Promise<Object>} Display configuration.
 */
export async function getDisplayConfig() {
  const response = await fetch('/api/display-config');

  if (!response.ok) {
    console.warn('Failed to fetch display config, using defaults');
    return {
      width: 600,
      height: 448,
      thumb_width: 150,
      thumb_height: 112,
      model: 'impression-5.7-default',
      color: 'multi',
    };
  }

  return response.json();
}

/** Fetch current gallery metadata before rebuilding a saved photo. */
export async function getGalleryImages() {
  const response = await fetch('/api/images', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load the latest photo settings.');
  return response.json();
}

/**
 * Upload a cache image (display-sized PNG) to the server.
 * @param {string} filename - Original filename (without .png extension).
 * @param {Blob} blob - PNG blob data.
 * @param {string} filter - Filter name to save in metadata.
 * @param {string} fitMode - Fit mode ("contain" or "cover").
 * @param {number} saturation - Saturation value.
 * @param {number} brightness - Brightness value.
 * @param {number} contrast - Contrast value.
 * @param {string} ditherAlgorithm - Dither algorithm name.
 * @param {string} sessionId - Session ID for lock verification.
 * @returns {Promise<Object>} Server response.
 */
export async function uploadCache(
  filename,
  blob,
  filter,
  fitMode,
  saturation,
  brightness,
  contrast,
  ditherAlgorithm,
  sessionId,
  photoRevision = getCurrentPhotoRevision(),
) {
  const formData = new FormData();
  formData.append('filename', filename);
  formData.append('photo_rotation_revision', String(photoRevision));
  formData.append('rotation_revision', String(cachedDisplayConfig().rotationRevision || 0));
  if (filter) {
    formData.append('filter', filter);
    formData.append('saturation', saturation.toString());
    formData.append('brightness', brightness.toString());
    formData.append('contrast', contrast.toString());
    formData.append('dither_algorithm', ditherAlgorithm);
  }
  if (fitMode) {
    formData.append('fit_mode', fitMode);
  }
  formData.append('session_id', sessionId);
  formData.append('file', blob, `${filename}.png`);

  const response = await fetch('/api/upload-cache', {
    method: 'POST',
    body: formData,
  });

  return readJson(response, 'Failed to upload cache');
}

/**
 * Upload a thumbnail image (150x112 PNG) to the server.
 * @param {string} filename - Original filename (without .png extension).
 * @param {Blob} blob - PNG blob data.
 * @param {string} sessionId - Session ID for lock verification.
 * @returns {Promise<Object>} Server response.
 */
export async function uploadThumb(
  filename,
  blob,
  sessionId,
  photoRevision = getCurrentPhotoRevision(),
) {
  const formData = new FormData();
  formData.append('filename', filename);
  formData.append('photo_rotation_revision', String(photoRevision));
  formData.append('rotation_revision', String(cachedDisplayConfig().rotationRevision || 0));
  formData.append('session_id', sessionId);
  formData.append('file', blob, `${filename}.png`);

  const response = await fetch('/api/upload-thumb', {
    method: 'POST',
    body: formData,
  });

  return readJson(response, 'Failed to upload thumbnail');
}

/**
 * Upload a dithered image (display-palette PNG) to the server.
 * @param {string} filename - Original filename (without .png extension).
 * @param {Blob} blob - PNG blob data.
 * @param {string} filter - Filter name used for the cached image.
 * @param {string} fitMode - Fit mode ("contain" or "cover").
 * @param {number} saturation - Saturation value used for dithering.
 * @param {number} brightness - Brightness value used for dithering.
 * @param {number} contrast - Contrast value used for dithering.
 * @param {string} ditherAlgorithm - Dither algorithm name.
 * @returns {Promise<Object>} Server response.
 */
export async function uploadDithered(
  filename,
  blob,
  filter,
  fitMode,
  saturation,
  brightness,
  contrast,
  ditherAlgorithm,
  sessionId,
  photoRevision = getCurrentPhotoRevision(),
) {
  const formData = new FormData();
  formData.append('filename', filename);
  formData.append('photo_rotation_revision', String(photoRevision));
  formData.append('rotation_revision', String(cachedDisplayConfig().rotationRevision || 0));
  formData.append('filter', filter);
  formData.append('fit_mode', fitMode);
  formData.append('saturation', saturation.toString());
  formData.append('brightness', brightness.toString());
  formData.append('contrast', contrast.toString());
  formData.append('dither_algorithm', ditherAlgorithm);
  formData.append('session_id', sessionId);
  formData.append('file', blob, `${filename}.png`);

  const response = await fetch('/api/upload-dithered', {
    method: 'POST',
    body: formData,
  });

  return readJson(response, 'Failed to upload dithered image');
}

/**
 * Submit a flash job to display an image on the e-ink screen.
 * @param {string} filename - Filename to flash.
 * @param {boolean} flashTwice - Whether to flash the image twice.
 * @param {string} sessionId - Session ID for lock verification.
 * @returns {Promise<Object>} Server response with job_id.
 */
export async function submitFlashJob(
  filename,
  flashTwice,
  sessionId,
  photoRevision = getCurrentPhotoRevision(),
) {
  const formData = new FormData();
  formData.append('submission.filename', filename);
  formData.append('submission.photo_rotation_revision', String(photoRevision));
  formData.append('submission.rotation_revision', String(cachedDisplayConfig().rotationRevision || 0));
  formData.append('submission.image_file_path', `images/dithered/${filename}.png`);
  formData.append('submission.session_id', sessionId);
  if (flashTwice) {
    formData.append('submission.flash_twice', 'true');
  }

  const response = await fetch('/flash', {
    method: 'POST',
    body: formData,
  });

  return readJson(response, 'Failed to submit flash job');
}

/**
 * Get the status of a specific flash job.
 * @param {string} jobId - The flash job ID.
 * @returns {Promise<Object>} Job status data.
 */
export async function getJobStatus(jobId) {
  const response = await fetch(`/api/flash/status/${jobId}`);

  return readJson(response, 'Failed to get job status');
}

/**
 * Get the global flash status (all jobs).
 * @returns {Promise<Object>} Flash status data.
 */
export async function getFlashStatus() {
  const response = await fetch('/api/flash/status');

  return readJson(response, 'Failed to get flash status');
}

/**
 * Check if a thumbnail exists for a given filename.
 * @param {string} filename - The filename to check.
 * @returns {Promise<Object>} Thumbnail status data.
 */
export async function getThumbStatus(filename) {
  const response = await fetch(`/api/thumb-status/${encodeURIComponent(filename)}`);

  return readJson(response, 'Failed to get thumbnail status');
}

/**
 * Acquire or refresh a lock on an image for editing.
 * @param {string} filename - The filename to lock.
 * @param {string} sessionId - The session ID requesting the lock.
 * @param {boolean} [refreshOnly=false] - True for keepalive refresh without acquiring new lock.
 * @param {AbortSignal} [signal] - Optional abort signal for request cancellation.
 * @returns {Promise<Object>} Lock response {locked, expires_in_secs, reason}.
 */
export async function lockImage(filename, sessionId, refreshOnly = false, signal = undefined) {
  const response = await fetch('/api/lock-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename,
      session_id: sessionId,
      refresh_only: refreshOnly,
    }),
    signal,
  });

  return readJson(response, 'Failed to lock image');
}

/**
 * Release a lock on an image.
 * @param {string} filename - The filename to unlock.
 * @param {string} sessionId - The session ID releasing the lock.
 * @returns {Promise<Object>} Unlock response {success}.
 */
export async function unlockImage(filename, sessionId) {
  const response = await fetch('/api/unlock-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, session_id: sessionId }),
  });

  return readJson(response, 'Failed to unlock image');
}

/**
 * Delete a photo and all of its saved versions.
 * @param {string} filename - The filename to delete.
 * @param {string} sessionId - The session ID holding the photo's edit lock.
 * @returns {Promise<Object>} Delete response {success, filename, warnings}.
 */
export async function deleteImage(filename, sessionId) {
  const response = await fetch('/api/delete-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, session_id: sessionId }),
  });

  return readJson(response, 'Failed to delete image');
}

/**
 * Upload an original image file to the server.
 * Uses XMLHttpRequest for progress tracking.
 * @param {File} file - The file to upload.
 * @param {Function} onProgress - Progress callback (event).
 * @param {Function} onSuccess - Success callback (response).
 * @param {Function} onError - Error callback (error).
 * @param {string} [sessionId] - Owner of the reserved filename.
 * @returns {XMLHttpRequest} The XHR object (for abort if needed).
 */
export function uploadOriginalImage(file, onProgress, onSuccess, onError, sessionId) {
  const formData = new FormData();
  formData.append('submission.file', file);
  if (sessionId) formData.append('submission.session_id', sessionId);

  const xhr = new XMLHttpRequest();

  xhr.upload.addEventListener('progress', onProgress);

  xhr.addEventListener('load', () => {
    if (xhr.status === 200) {
      try {
        const data = JSON.parse(xhr.responseText);
        if (data.success === false) {
          onError(new Error(data.message || 'Upload failed'));
        } else {
          onSuccess(data);
        }
      } catch (error) {
        onError(new Error('Failed to parse server response'));
      }
    } else {
      // The server explains failures in JSON; a proxy or a dropped connection may not.
      let message = `Upload failed with status ${xhr.status}`;
      try {
        message = JSON.parse(xhr.responseText).message || message;
      } catch (error) {
        // Keep the status.
      }
      onError(new Error(message));
    }
  });

  xhr.addEventListener('error', () => {
    onError(new Error('Network error during upload'));
  });

  xhr.open('POST', '/upload');
  xhr.send(formData);

  return xhr;
}
