import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {androidApp} from '../core/platform.js';
import {allowed, begin, end} from '../core/operations.js';
import {imageSettings, validatePhoto} from '../core/settings.js';
import {pendingPhotoRotation} from '../core/photo-rotation.js';
import {request, savePhoto, getPhoto} from '../services/frame-client.js';
import {processPhoto} from '../services/processor.js';
import {activity, controls, showView, renderGallery, renderImports} from './render.js';
import {useDraft} from './editor.js';
import {refreshSlideshow} from './slideshow.js';

export async function refreshGallery({refreshStatus = true} = {}) {
  const frame = state.frame;
  if (!frame || !state.connected) return;
  // A newer read, reconnect or tag write supersedes this snapshot, even if
  // the older request returns an error. Thumbnail loading has its own lifetime.
  const generation = ++state.galleryRequestGeneration;
  const current = () => state.connected && state.frame === frame && generation === state.galleryRequestGeneration;
  let images;
  try {images = await request(frame.base, '/api/images');}
  catch (error) {if (current()) throw error; return;}
  if (!current()) return;
  if (!Array.isArray(images)) throw new Error('The frame returned an invalid gallery.');
  state.images = images;
  el['gallery-status'].textContent = '';
  renderGallery(selectPhoto);
  if (refreshStatus) void refreshSlideshow();
}

export async function selectPhoto(image, base) {
  if (!allowed(state, 'open') || !state.connected || state.frame?.base !== base) return;
  begin(state, 'open'); controls();
  try {
    const blob = await getPhoto(base, image.filename);
    if (state.frame?.base !== base) return;
    const sourceSettings = imageSettings(image);
    await useDraft({blob, sourceDeviceId: state.frame?.id, sourceFrame: base, sourceFilename: image.filename, name: image.filename,
      sourceVersion:image.original_version, sourceComplete:!image.needs_processing, sourceSettings, ...sourceSettings});
  } catch (error) { el['gallery-status'].textContent = `Could not open photo: ${error.message}`; }
  finally { end(state, 'open'); controls(); }
}

export async function importPhotos(files) {
  if (files.length && androidApp && (!state.foreground || state.connecting)) {
    // Picker results can arrive before or during resume's identity verification.
    state.pendingPhotoImport = {files, deviceId: state.frame?.id};
    return;
  }
  if (!allowed(state, 'import') || !state.connected) return;
  begin(state, 'import'); controls();
  state.imports = files.map(file => ({draft: {blob: file, name: file.name, ...imageSettings()}, status: 'Waiting'}));
  showView('gallery'); end(state, 'import'); await runImports();
}

export async function regenerateGallery() {
  // Keep an uncertain save's receipt available for retry instead of superseding it
  // with background regeneration (including after closing/reopening the app).
  const pending = state.images.filter(image => image.needs_processing
    && !pendingPhotoRotation(state.draft, state.frame.base, image.filename));
  if (!pending.length || !allowed(state, 'import') || !state.connected) return;
  begin(state, 'import'); controls();
  state.imports = pending.map(image => ({regenerate:true, draft:{sourceFrame:state.frame.base,
    sourceFilename:image.filename, name:image.filename, ...imageSettings(image)}, status:'Waiting'}));
  showView('gallery');
  end(state, 'import');
  await runImports();
}

export async function runImports() {
  if (!allowed(state, 'import') || !state.connected) return;
  begin(state, 'import'); state.importing = true; controls(); renderImports();
  for (const item of state.imports) {
    if (item.status === 'Saved') continue;
    item.error = null;
    const base = state.frame.base;
    const filename = item.draft.sourceFilename;
    try {
      if (item.regenerate) {
        // Prepare outside the write lock. savePhoto checks this snapshot again.
        const latest = (await request(base, '/api/images')).find(image => image.filename === filename);
        if (!latest) throw new Error('This photo was removed from the frame.');
        if (!latest.needs_processing) {item.status = 'Saved'; continue;}
        const sourceSettings = imageSettings(latest);
        // A rebuild starts from the latest frame settings on every attempt.
        // A previous attempt's rotation receipt belongs to the old snapshot.
        Object.assign(item.draft, sourceSettings, {sourceSettings, sourceVersion:latest.original_version, pending_photo_rotation:null});
        item.status = 'Loading original…'; renderImports();
        item.draft.blob = await getPhoto(base, filename);
      }
      validatePhoto(item.draft.blob);
      item.status = 'Making preview…'; renderImports();
      const prepared = await processPhoto(item.draft, state.config);
      const saved = await savePhoto({base, draft: item.draft, prepared, session: state.session, regenerate:item.regenerate,
        onStored: ({base, filename, ...saved}) => {Object.assign(item.draft, saved, {sourceFrame:base, sourceFilename:filename});},
        onProgress: message => {item.status = message; renderImports();}});
      item.draft.sourceFrame = saved.base; item.draft.sourceFilename = saved.filename; item.status = 'Saved';
    } catch (error) {item.status = 'Failed'; item.error = error.message;}
    finally {if (item.regenerate) delete item.draft.blob;}
    renderImports();
    if (!state.connected) break;
  }
  state.importing = false; renderImports();
  await refreshGallery().catch(error => {el['gallery-status'].textContent = error.message;});
  end(state, 'import'); controls();
}

export async function chooseFiles(files) {
  if (!files.length || !allowed(state, 'choose') || !state.config) return;
  if (files.length > 1) {
    if (!state.connected) {activity('Connect to add multiple photos', 'You can keep editing one photo offline. Adding photos to the frame needs WiFi.', true); return;}
    await importPhotos(files); return;
  }
  const [file] = files;
  try {validatePhoto(file);} catch (error) {activity('Could not open photo', error.message, true); return;}
  begin(state, 'choose'); controls();
  el.activity.hidden = true;
  await useDraft({blob: file, name: file.name});
  end(state, 'choose'); controls();
}

export async function resumePhotoImport() {
  if (!state.pendingPhotoImport || !state.foreground || state.connecting) return;
  const {files, deviceId} = state.pendingPhotoImport;
  state.pendingPhotoImport = null;
  if (!state.connected || state.frame?.id !== deviceId) {
    activity('Could not add the selected photos', 'Reconnect to your frame, then choose the photos again.', true);
    return;
  }
  await importPhotos(files);
}
