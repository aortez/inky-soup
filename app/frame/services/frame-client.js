import {pendingPhotoRotation} from '../core/photo-rotation.js';
import {deviceFetch} from './transport.js';
import {imageSettings, settingIds} from '../core/settings.js';

export function normalizeAddress(input) {
  const raw = String(input || '').trim();
  const url = new URL(raw.includes('://') ? raw : `http://${raw}`);
  const host = url.hostname.toLowerCase();
  const parts = host.split('.').map(Number);
  const ipv4 = parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
  const private4 = ipv4 && (parts[0] === 10 || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || !(host.endsWith('.local') || private4)) {
    throw new Error('Use your frame’s .local address or a private WiFi IP address.');
  }
  if (url.pathname !== '/' || url.search || url.hash) throw new Error('Enter just the frame address, without a page or query.');
  const authority = (raw.includes('://') ? raw.split('://')[1] : raw).split('/')[0];
  if (!url.port && !/:\d+$/.test(authority)) url.port = '8000';
  return url.origin;
}

export async function request(base, path, options = {}) {
  let response;
  try {
    response = await deviceFetch(base, path, {
      credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(60000), ...options,
    });
  } catch (error) {
    if (error?.message && !['TypeError', 'AbortError', 'TimeoutError'].includes(error.name)) throw error;
    throw new Error('Cannot reach the frame. Use the same WiFi, allow local-network access, then reconnect.');
  }
  if (!response.ok) {
    let detail;
    try { detail = (await response.json()).message; } catch { /* Older routes return an HTML error. */ }
    const error = new Error(detail || (response.status === 404
      ? 'This frame needs the app API update, or the previous job is no longer available.'
      : `The frame rejected the request (${response.status}).`));
    error.status = response.status;
    throw error;
  }
  const result = await response.json();
  if (result.success === false) throw new Error(result.message || 'The frame could not save this image.');
  return result;
}

export function validateConfig(config) {
  const dimensions = {'impression-13.3-2025': [1600, 1200], 'impression-5.7': [600, 448]};
  const expected = dimensions[config.model];
  const rotation = config.rotation_degrees ?? 0;
  const revision = config.rotation_revision ?? 0;
  const physical = [config.physical_width ?? config.width, config.physical_height ?? config.height];
  const logical = [90, 270].includes(rotation) ? physical.slice().reverse() : physical;
  if (!expected || ![0, 90, 180, 270].includes(rotation) || !Number.isSafeInteger(revision) || revision < 0
      || expected[0] !== physical[0] || expected[1] !== physical[1]
      || logical[0] !== config.width || logical[1] !== config.height) {
    throw new Error('This display configuration is not supported by this app yet.');
  }
  return {...config, rotation_degrees:rotation, rotation_revision:revision,
    orientation_supported:config.orientation_supported ?? config.rotation_revision !== undefined};
}

export function jsonPost(base, path, body) {
  return request(base, path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.append(key, String(value));
  return data;
}

export class PhotoConflictError extends Error {}

// The frame also uses this lease to defer slideshows. Hold it only for the
// check and write, never while preparing a preview or waiting for user input.
async function withPhotoWrite(base, filename, session, write) {
  const data = {filename, session_id:session};
  const lock = await jsonPost(base, '/api/lock-image', data);
  if (!lock.locked) throw new Error('Another device is updating this photo. Try again in a moment.');
  let renewal;
  let lockError;
  const timer = setInterval(() => {
    if (renewal || lockError) return;
    renewal = jsonPost(base, '/api/lock-image', {...data, refresh_only:true})
      .then(result => {
        if (!result.locked) lockError = new Error('The frame stopped the photo update. Try again.');
      })
      .catch(error => {lockError = error;})
      .finally(() => {renewal = null;});
  }, 10000);
  try {
    return await write(async () => {
      await renewal;
      if (lockError) throw lockError;
    });
  } finally {
    clearInterval(timer);
    await jsonPost(base, '/api/unlock-image', data).catch(() => {});
  }
}

// Older frames and pre-upgrade drafts have no original version. Compare the
// exact bytes on those writes so a same-name replacement is still protected.
async function sameOriginal(base, image, draft) {
  if (image.original_version && draft.sourceVersion) return image.original_version === draft.sourceVersion;
  const original = await getPhoto(base, image.filename);
  if (original.size !== draft.blob.size) return false;
  const chunk = 256 * 1024;
  for (let offset = 0; offset < original.size; offset += chunk) {
    const read = async blob => new Uint8Array(await blob.slice(offset, offset + chunk).arrayBuffer());
    const [left, right] = await Promise.all([read(original), read(draft.blob)]);
    if (!left.every((byte, index) => byte === right[index])) return false;
  }
  return true;
}

// Tags are saved independently. Only compare the adjustments that a pixel
// upload would replace, using the version the draft actually started from.
async function checkSource(base, filename, draft, {pending, saving, regenerate} = {}) {
  const images = await request(base, '/api/images');
  if (!Array.isArray(images)) throw new Error('Could not verify the photo on the frame.');
  const image = images.find(item => item.filename === filename);
  if (!image) throw new PhotoConflictError('This photo was removed from the frame.');
  // Another client may have finished the rebuild while we prepared the preview.
  if (regenerate && !image.needs_processing) return null;
  const current = imageSettings(image);
  const source = draft.sourceSettings || imageSettings(draft);
  const rotated = current.photo_rotation_revision !== source.photo_rotation_revision
    || current.photo_rotation_degrees !== source.photo_rotation_degrees;
  // A lost rotation response is retried with the same operation ID. The
  // frame verifies that receipt before accepting any more pixels.
  if (rotated && !(pending && pending.expected_revision === source.photo_rotation_revision
      && current.photo_rotation_revision === pending.expected_revision + 1
      && current.photo_rotation_degrees === pending.photo_rotation_degrees)) {
    throw new PhotoConflictError('This photo was rotated elsewhere.');
  }
  // A lost response may leave the frame one save ahead of the draft. If the
  // user made more changes, require a receipt for that exact earlier save.
  // Older servers only support replaying the same adjustments.
  const matches = settings => settingIds.every(key => key === 'photo_rotation_degrees' || current[key] === settings[key]);
  const receipt = draft.pendingCache;
  const committed = receipt?.id && image.cache_operation_id === receipt.id && matches(receipt.settings);
  if (!matches(source) && !(saving && (matches(saving) || committed))) {
    throw new PhotoConflictError('The adjustments changed on the frame.');
  }
  if (!await sameOriginal(base, image, draft)) {
    throw new PhotoConflictError('The original photo was replaced.');
  }
  return image;
}

export async function savePhoto({base, draft, prepared, session, onProgress = () => {}, onStored = () => {}, display = false, regenerate = false}) {
  // A unique name prevents replacement of an existing original if an upload is retried.
  const extension = {'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif'}[draft.blob.type] || 'jpg';
  const existing = draft.sourceFrame === base && draft.sourceFilename;
  const filename = existing || `${crypto.randomUUID()}.${extension}`;
  const settings = imageSettings(draft);
  const metadata = {filename, session_id: session, filter: settings.filter, fit_mode: settings.fit,
    rotation_revision: prepared.rotation_revision ?? 0,
    saturation: settings.saturation, brightness: settings.brightness, contrast: settings.contrast, dither_algorithm: settings.dither};
  onProgress('Saving your photo…');
  return withPhotoWrite(base, filename, session, async checkLock => {
    let revision = existing ? settings.photo_rotation_revision : 0;
    if (!prepared.photo_rotation_supported && (settings.photo_rotation_degrees || revision)) {
      throw new Error('Update the frame software before saving a rotated photo.');
    }
    const pending = existing ? pendingPhotoRotation(draft, base, filename) : null;
    let sourceSettings = imageSettings();
    let sourceComplete = false;
    let sourceVersion;
    let cacheId;
    if (existing) {
      const latest = await checkSource(base, filename, draft, {pending, saving:settings, regenerate});
      if (!latest) return {filename, base};
      sourceSettings = imageSettings(latest);
      sourceComplete = !latest.needs_processing;
      sourceVersion = latest.original_version;
      // Rebuilding unchanged settings preserves the original writer's receipt.
      if (regenerate) cacheId = latest.cache_operation_id;
      await checkLock();
    } else {
      const original = new FormData();
      original.append('submission.file', draft.blob, filename);
      original.append('submission.session_id', session);
      const uploaded = await request(base, '/upload', {method: 'POST', body: original});
      if (uploaded.filename !== filename) throw new Error('The frame returned an unexpected image name.');
      sourceVersion = uploaded.original_version;
      await onStored({base, filename, sourceVersion, sourceSettings, sourceComplete:false, pendingCache:null, photo_rotation_revision:0, pending_photo_rotation:null});
    }
    if (prepared.photo_rotation_supported && prepared.photo_rotation_degrees !== settings.photo_rotation_degrees) {
      throw new Error('The photo changed. Wait for a new preview.');
    }
    // A rebuild uses the verified revision as-is. Even a no-op rotation
    // would replace another device's receipt for a lost rotation response.
    if (prepared.photo_rotation_supported && !regenerate) {
      const applyRotation = async operation => {
        // Persist before sending: the response can be lost after the server commits.
        await onStored({base, filename, photo_rotation_revision:revision, pending_photo_rotation:operation});
        await checkLock();
        try {
          const rotation = await jsonPost(base, '/api/settings/photo-rotation', {filename, session_id:session,
            operation_id:operation.operation_id, photo_rotation_degrees:operation.photo_rotation_degrees,
            expected_revision:operation.expected_revision});
          revision = rotation.photo_rotation_revision;
        } catch (error) {
          if (error.status === 409) throw new PhotoConflictError('This photo was rotated elsewhere.');
          throw error;
        }
        if (revision !== sourceSettings.photo_rotation_revision) sourceComplete = false;
        sourceSettings = {...sourceSettings, photo_rotation_degrees:operation.photo_rotation_degrees, photo_rotation_revision:revision};
        await onStored({base, filename, sourceSettings, sourceComplete, photo_rotation_revision:revision, pending_photo_rotation:null});
      };
      if (pending) await applyRotation(pending);
      // The user may have chosen another angle since an interrupted save.
      if (!pending || pending.photo_rotation_degrees !== settings.photo_rotation_degrees) {
        await applyRotation({base, filename, operation_id:crypto.randomUUID(),
          photo_rotation_degrees:settings.photo_rotation_degrees, expected_revision:revision});
      }
    }
    if (prepared.photo_rotation_supported) metadata.photo_rotation_revision = revision;
    const savedSettings = {...settings, photo_rotation_revision:revision};
    if (!regenerate) {
      cacheId = crypto.randomUUID();
      await onStored({base, filename, sourceVersion, sourceSettings, sourceComplete:false,
        pendingCache:{id:cacheId, settings:savedSettings}});
    }
    for (const [path, blob, label] of [
      ['/api/upload-cache', prepared.cache, 'Saving the preview…'],
      ['/api/upload-thumb', prepared.thumb, 'Saving the thumbnail…'],
      ['/api/upload-dithered', prepared.dithered, 'Sending the display image…'],
    ]) {
      await checkLock();
      onProgress(label);
      const body = form(metadata); body.append('file', blob, `${filename}.png`);
      if (path === '/api/upload-cache' && cacheId) body.append('cache_operation_id', cacheId);
      await request(base, path, {method: 'POST', body});
      // The cache upload commits the adjustments, even if a later step fails.
      if (path === '/api/upload-cache') {
        await onStored({base, filename, sourceVersion, sourceComplete:false, sourceSettings:savedSettings, pendingCache:null});
      }
    }
    await onStored({base, filename, sourceComplete:true});
    if (!display) return {filename, base};
    await checkLock();
    onProgress('Starting the display refresh…');
    const body = form({'submission.filename': filename, 'submission.image_file_path': `images/dithered/${filename}.png`,
      'submission.rotation_revision': prepared.rotation_revision ?? 0,
      'submission.photo_rotation_revision': metadata.photo_rotation_revision ?? 0,
      'submission.session_id': session, 'submission.flash_twice': false});
    const job = await request(base, '/flash', {method: 'POST', body});
    return {id: job.job_id, filename, base};
  });
}

export async function sendPhoto(options) {
  return savePhoto({...options, display: true});
}

export async function sendTestCard(base, blob, config) {
  const body = form({rotation_revision:config.rotation_revision});
  body.append('file', blob, 'orientation-test-card.png');
  const job = await request(base, '/api/flash-test-card', {method:'POST', body});
  return {id:job.job_id, base, filename:'orientation-test-card.png', kind:'test-card'};
}

export async function deletePhoto(base, draft, session) {
  const filename = draft.sourceFilename;
  return withPhotoWrite(base, filename, session, async checkLock => {
    await checkSource(base, filename, draft);
    await checkLock();
    return jsonPost(base, '/api/delete-image', {filename, session_id: session});
  });
}

export async function getPhoto(base, filename, thumbnail = false) {
  const path = thumbnail ? `thumbs/${encodeURIComponent(filename)}.png` : encodeURIComponent(filename);
  const response = await deviceFetch(base, `/images/${path}`, {binary: true, signal: AbortSignal.timeout(60000)});
  if (!response.ok) throw new Error('Could not load this photo from the frame.');
  return response.blob();
}
