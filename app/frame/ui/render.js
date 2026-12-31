import {androidApp} from '../core/platform.js';
import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {frameSize} from '../core/preview-profile.js';
import {allowed} from '../core/operations.js';
import {photoCaption, settingIds} from '../core/settings.js';
import {FAVORITE, photoTags, knownTags} from '../core/tags.js';
import {canShowTags, slideshowSupported, describeSlideshow} from '../core/slideshow.js';
import {getPhoto} from '../services/frame-client.js';
import {describeUpdate, updateBlockReason} from '../core/app-update.js';

export function activity(title, detail = '', error = false, progress = 'none', target = 'editor') {
  if (target === 'editor') el['save-copy'].hidden = true;
  const prefix = target === 'test-card' ? 'test-' : '';
  el[`${prefix}activity`].hidden = false;
  el[`${prefix}activity`].dataset.error = String(error);
  el[`${prefix}activity-title`].textContent = title;
  el[`${prefix}activity-detail`].textContent = detail;
  el[`${prefix}send-progress`].hidden = progress === 'none';
  el[`${prefix}send-progress`].dataset.state = progress;
  if (progress === 'complete') el[`${prefix}send-progress`].setAttribute('aria-valuenow', '1');
  else el[`${prefix}send-progress`].removeAttribute('aria-valuenow');
}

function updateControls() {
  const update = state.update;
  const status = update?.status;
  const installBlocked = updateBlockReason(state, 'Install', 'installing');
  const detail = describeUpdate(update, installBlocked);
  el['app-version'].textContent = state.installed ? `Sparkle Duck ${state.installed.versionName} (build ${state.installed.versionCode})` : 'The app version is unavailable.';
  el['check-updates'].disabled = !state.installed || ['checking', 'downloading', 'installing'].includes(status);
  el['check-updates'].textContent = status === 'checking' ? 'Checking…' : 'Check for updates';
  el['download-update'].hidden = !['available', 'downloading'].includes(status);
  el['download-update'].textContent = status === 'downloading' ? 'Cancel download' : 'Download update';
  el['download-update'].disabled = status === 'downloading' && !update.cancelReady;
  el['install-update'].hidden = !['downloaded', 'installing'].includes(status);
  el['install-update'].disabled = status === 'installing' || Boolean(installBlocked);
  el['update-progress'].hidden = status !== 'downloading';
  el['update-progress'].max = update?.total || update?.release?.apk_size || 1;
  el['update-progress'].value = update?.received || 0;
  el['update-status'].textContent = detail;
  // The banner mirrors Settings so a pending update and its progress are visible from every view.
  el['app-update'].hidden = !['available', 'downloading', 'downloaded', 'installing'].includes(status);
  el['reload-app'].textContent = {downloading: 'Downloading…', downloaded: 'Install', installing: 'Installing…'}[status] || 'Download';
  el['reload-app'].disabled = ['downloading', 'installing'].includes(status) || (status === 'downloaded' && Boolean(installBlocked));
  el['app-update-detail'].textContent = detail;
}

function renderConnection() {
  const {frame, connected, connection} = state;
  el.connection.classList.toggle('connected', connected);
  el['frame-name'].textContent = frame ? frame.name || new URL(frame.base).hostname : 'Connect a frame';
  let detail = '';
  if (connected) detail = `Connected frame · ${frameSize(state.config.model)}`;
  else if (connection === 'connect' || connection === 'reconnect') detail = 'Connecting…';
  else if (!navigator.onLine) detail = 'Offline';
  else if (frame) detail = 'Not connected';
  el['frame-detail'].textContent = detail;
}

export function controls() {
  renderConnection();
  if (androidApp) updateControls();
  else {
    el['app-update'].hidden = !state.updateWorker;
    const updateBlocked = updateBlockReason(state);
    el['reload-app'].disabled = state.updating || Boolean(updateBlocked);
    el['reload-app'].textContent = state.updating ? 'Reloading…' : 'Reload';
    el['app-update-detail'].textContent = state.updating ? 'Saving your draft and opening the new version…'
      : state.updateError || updateBlocked || 'A new version is ready. Reload when you’re ready; your draft will be kept.';
  }
  const can = name => allowed(state, name);
  // A display job holds back connecting until its frame is lost. Android then
  // follows the job by connecting again, or by setting the frame up again; the
  // website checks the job's status instead.
  const androidConnect = state.connected ? 'connect' : 'reconnect';
  el['frame-picker'].disabled = !can('select-frame');
  el['discover-frames'].disabled = !can('discover');
  for (const button of el['nearby-frames'].querySelectorAll('button')) button.disabled = !can('connect');
  el['frame-recovery'].hidden = !androidApp || state.connected;
  el.connect.disabled = !state.session || !can(androidApp ? androidConnect : 'connect');
  el.address.disabled = !can('connect');
  el.forget.disabled = !can('forget');
  el['photo-stage'].hidden = !state.config && !state.draft;
  el['pick-photo'].disabled = !can('choose') || !state.config;
  el['refresh-gallery'].disabled = !can('refresh') || !state.connected;
  for (const button of el.gallery.querySelectorAll('.gallery-photo')) {
    button.disabled = !can('open') || !state.connected;
  }
  const existing = state.draft?.sourceFrame === state.frame?.base && state.draft?.sourceFilename;
  for (const id of settingIds) el[id].disabled = !can('adjust');
  el.photo_rotation_degrees.disabled ||= !state.config?.photo_rotation_supported;
  const orientationChanged = state.connected && Number(el.orientation.value) !== state.config?.rotation_degrees;
  el['orientation-size'].textContent = !state.connected ? 'Connect a frame to adjust'
    : el.orientation.selectedOptions[0].textContent + (orientationChanged ? ' · Unsaved' : '');
  el['orientation-changes'].hidden = !orientationChanged;
  el['orientation-test'].hidden = !state.connected || !state.config?.orientation_test_supported || orientationChanged;
  el['test-orientation'].disabled = !can('test-card') || el['orientation-test'].hidden;
  el.send.disabled = !can('store') || !state.prepared || !state.connected;
  el.save.disabled = el.send.disabled;
  el['draft-status'].textContent = existing ? 'Unsaved changes' : 'Not saved to frame';
  el['draft-status'].hidden = !state.draft || Boolean(existing && state.draft.sourceComplete !== false && state.draft.sourceSettings
    && settingIds.every(id => state.draft[id] === state.draft.sourceSettings[id]));
  el['save-copy'].disabled = el.save.disabled || !existing;
  if (!existing) el['save-copy'].hidden = true;
  el.delete.hidden = !existing;
  el.delete.disabled = !can('delete') || !state.connected;
  el['add-photos'].disabled = !can('import') || !state.connected;
  el['retry-imports'].disabled = !can('import') || !state.connected;
  el.orientation.disabled = !can('orientation') || !state.connected || !state.config?.orientation_supported;
  el['save-orientation'].disabled = el.orientation.disabled || !orientationChanged;
  el['save-hint'].hidden = !state.draft || state.connected || state.connecting || Boolean(state.job);
  el['photo-actions'].setAttribute('aria-busy', String(state.operation === 'store' || Boolean(state.job)));
  el['setup-link'].hidden = androidApp || !can('setup');
  el['add-frame'].hidden = !androidApp;
  el['add-frame'].disabled = !state.session || !can(androidConnect);
  el['preview-profile'].hidden = !androidApp || state.connected;
  for (const id of ['preview-model', 'preview-layout']) el[id].disabled = !can('preview-profile') || state.connected;
  renderTags(); renderSlideshow();
}

// The frame's gallery entry for the photo being edited, once it's saved there.
export function editedImage() {
  const draft = state.draft;
  if (!draft?.sourceFilename || draft.sourceFrame !== state.frame?.base) return undefined;
  return state.images.find(image => image.filename === draft.sourceFilename);
}

// Rebuilds a list only when its contents change, so a control in it keeps focus
// through the frequent renders.
function replaceList(list, key, items) {
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren(...items());
}

function showStar(star, tags) {
  const favorite = Boolean(tags?.includes(FAVORITE));
  star.setAttribute('aria-pressed', String(favorite));
  star.textContent = favorite ? '★' : '☆';
}

function showGalleryTags(item, image, supported) {
  const tags = supported ? photoTags(image) : null;
  const star = item.querySelector('.star');
  star.hidden = !tags; showStar(star, tags);
  star.disabled = !allowed(state, 'tag') || !state.connected;
  item.hidden = Boolean(supported && state.galleryTag && !tags?.includes(state.galleryTag));
}

function tagChip(tag) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'secondary'; button.dataset.tag = tag;
  button.setAttribute('aria-label', `Remove tag ${tag}`);
  const mark = document.createElement('span'); mark.textContent = '×'; mark.setAttribute('aria-hidden', 'true');
  button.append(tag, mark); item.append(button);
  return item;
}

// The gallery's stars and tag filter, and the tags of the photo being edited.
export function renderTags() {
  const supported = canShowTags(state.slideshow);
  const images = new Map(state.images.map(image => [image.filename, image]));
  for (const item of el.gallery.children) showGalleryTags(item, images.get(item.dataset.filename), supported);
  const filters = supported ? knownTags(state.images, state.galleryTag ? [state.galleryTag] : []) : [];
  el['gallery-filter-label'].hidden = !filters.length;
  replaceList(el['gallery-filter'], filters.join(','), () => [new Option('All photos', ''), ...filters.map(tag => new Option(tag, tag))]);
  el['gallery-filter'].value = state.galleryTag;
  el['pick-saved'].hidden = Boolean(state.draft) || !state.connected || !state.images.length;
  if (!state.images.length) {
    el['gallery-empty'].hidden = false;
    el['gallery-empty'].textContent = state.connected ? 'No photos on this frame yet.' : 'Connect a frame to see its photos.';
  } else {
    const shown = !supported || state.images.some(image => !state.galleryTag || photoTags(image)?.includes(state.galleryTag));
    el['gallery-empty'].hidden = shown;
    if (!shown) el['gallery-empty'].textContent = `No photo has the tag “${state.galleryTag}”.`;
  }
  const image = editedImage();
  const tags = supported ? photoTags(image) : null;
  if (el['photo-tags'].dataset.filename !== (image?.filename || '')) {
    el['photo-tags'].dataset.filename = image?.filename || '';
    el['tag-input'].value = ''; el['tag-status'].textContent = '';
  }
  el['photo-tags'].hidden = !tags;
  if (!tags) return;
  showStar(el.favorite, tags);
  const others = tags.filter(tag => tag !== FAVORITE);
  replaceList(el['tag-list'], others.join(','), () => others.map(tagChip));
  const suggestions = knownTags(state.images).filter(tag => tag !== FAVORITE && !tags.includes(tag));
  replaceList(el['tag-suggestions'], suggestions.join(','), () => suggestions.map(tag => new Option(tag)));
  const locked = !allowed(state, 'tag') || !state.connected;
  for (const control of [el.favorite, el['tag-input'], el['add-tag'], ...el['tag-list'].querySelectorAll('button')]) control.disabled = locked;
}

function renderInterval(hours) {
  const select = el['slideshow-interval'];
  const saved = el['slideshow-saved-hours'];
  // A saved non-preset interval needs its own option. Keep Custom available
  // to edit that value, even when it came from another device.
  saved.hidden = true;
  saved.value = '';
  select.value = String(hours);
  if (!select.value) {
    saved.hidden = false;
    saved.value = String(hours);
    saved.textContent = `Every ${hours} hours`;
    select.value = saved.value;
  }
  if (!el['slideshow-custom'].hidden) {
    select.value = 'custom';
    if (!state.slideshowIntervalDirty) el['slideshow-hours'].value = hours;
  }
}

function renderSlideshowSource(settings) {
  const choices = knownTags(state.images, [FAVORITE, ...settings.rotation_tags]);
  const multiple = choices.length > 1;
  el['slideshow-all'].checked = settings.rotation_all_photos;
  el['slideshow-by-tag'].checked = !settings.rotation_all_photos;
  el['slideshow-tag-label'].textContent = multiple ? 'By tag' : '★ Favorites';
  el['slideshow-filter'].hidden = !multiple || settings.rotation_all_photos;
  replaceList(el['slideshow-tags'], choices.join(','), () => choices.map(tag => {
    const label = document.createElement('label');
    const box = document.createElement('input'); box.type = 'checkbox'; box.value = tag;
    const text = document.createElement('span');
    text.textContent = tag === FAVORITE ? '★ Favorites' : tag;
    label.append(box, text);
    return label;
  }));
  for (const box of el['slideshow-tags'].querySelectorAll('input')) {
    box.checked = settings.rotation_tags.includes(box.value);
  }
}

// Borrow the gallery thumbnail. Polling never adds another request to the Pi.
function renderNextPhoto(filename) {
  const thumb = el['slideshow-thumb'];
  const url = state.galleryUrls.get(filename);
  thumb.hidden = !url;
  if (!url) thumb.removeAttribute('src');
  else if (thumb.src !== url) thumb.src = url;
}

// Show the frame's confirmed state, including after a lost write response.
// Never present a failed status read as an off switch.
export function renderSlideshow(values = false) {
  const current = state.slideshow;
  const status = current?.status;
  const supported = state.connected && slideshowSupported(status);
  const available = supported && !current.error;
  const hours = el['slideshow-hours'];
  const summary = available ? describeSlideshow(status, {
    refreshing:Boolean(state.job),
    customHours:!state.slideshowIntervalDirty ? undefined : hours.validity.valid ? hours.valueAsNumber : null,
  }) : null;
  const badge = el['slideshow-state'];
  badge.hidden = !summary;
  badge.textContent = summary?.state || '';
  badge.dataset.state = summary?.state || '';
  el['slideshow-count'].textContent = summary?.count || '';
  el['slideshow-detail'].textContent = !state.connected ? 'Connect your frame to set up its slideshow.'
    : !current ? 'Checking the slideshow…'
    : current.error || (summary ? summary.detail : 'Update your frame software to use the slideshow and tags.');
  el['slideshow-next'].hidden = !summary?.next;
  el['slideshow-time'].textContent = summary?.next || '';
  el['slideshow-filename'].textContent = summary?.next ? photoCaption(status.next_filename) : '';
  renderNextPhoto(summary?.next ? status.next_filename : null);
  el['refresh-slideshow'].disabled = !state.connected || state.busy || state.connecting;
  el['slideshow-controls'].hidden = !supported;
  if (!supported) return;

  const {settings} = status;
  if (values) {
    renderInterval(settings.rotation_interval_hours);
    renderSlideshowSource(settings);
  }
  const running = settings.rotation_enabled;
  const action = el['slideshow-enabled'];
  action.textContent = !available ? 'Status unavailable'
    : state.operation === 'stop-slideshow' ? 'Stopping…'
    : state.operation === 'slideshow' ? 'Saving…'
    : running ? 'Stop slideshow' : 'Start slideshow';
  action.classList.toggle('secondary', running);
  action.disabled = !available || !allowed(state, running ? 'stop-slideshow' : 'slideshow');
  const locked = !available || !allowed(state, 'slideshow');
  for (const input of el['slideshow-controls'].querySelectorAll('input, select, button[type=submit]')) input.disabled = locked;
  for (const input of el['slideshow-tags'].querySelectorAll('input')) input.disabled ||= settings.rotation_all_photos;
  el['slideshow-gallery'].hidden = !available || status.matching_count > 0;
}

export function showView(view) {
  window.scrollTo(0, 0);
  state.view = view;
  el['editor-panel'].hidden = view !== 'editor';
  el['gallery-panel'].hidden = view !== 'gallery';
  el['settings-panel'].hidden = view !== 'settings';
  if (view === 'settings' && state.job?.kind === 'test-card') el['orientation-card'].open = true;
  for (const [id, value] of [['choose-tab', 'editor'], ['gallery-tab', 'gallery'], ['settings-tab', 'settings']]) {
    if (value === view) el[id].setAttribute('aria-current', 'page');
    else el[id].removeAttribute('aria-current');
  }
}

export async function renderGallery(select) {
  const base = state.frame?.base;
  const generation = (state.galleryGeneration || 0) + 1;
  state.galleryGeneration = generation;
  for (const url of state.galleryUrls.values()) URL.revokeObjectURL(url);
  state.galleryUrls.clear();
  renderNextPhoto(null);
  el.gallery.replaceChildren();
  renderTags();
  // Load thumbnails in small batches so a large library does not overwhelm a Pi Zero.
  const entries = state.images.slice().reverse();
  for (let start = 0; start < entries.length; start += 4) {
    if (state.frame?.base !== base || state.galleryGeneration !== generation) return;
    await Promise.all(entries.slice(start, start + 4).map(async (image, index) => {
      // The star sits beside the photo's button, since buttons can't nest.
      const item = document.createElement('div'); item.className = 'gallery-item'; item.dataset.filename = image.filename;
      const button = document.createElement('button'); button.className = 'gallery-photo';
      const picture = document.createElement('img');
      picture.alt = ''; picture.loading = 'lazy';
      const caption = photoCaption(image.filename);
      const name = caption || `Photo ${start + index + 1}`;
      const label = document.createElement('span'); label.textContent = name;
      button.disabled = !allowed(state, 'open') || !state.connected;
      button.setAttribute('aria-label', name);
      button.append(picture, label); button.addEventListener('click', () => select(image, base));
      if (image.needs_processing) {
        const pending = document.createElement('small'); pending.textContent = 'Needs processing';
        button.append(pending);
      }
      const star = document.createElement('button'); star.className = 'star'; star.type = 'button';
      star.setAttribute('aria-label', `Favorite ${name}`);
      item.append(button, star); showGalleryTags(item, image, canShowTags(state.slideshow));
      el.gallery.append(item);
      try {
        if (!image.thumb_ready) return;
        const blob = await getPhoto(base, image.filename, true);
        if (state.frame?.base !== base || state.galleryGeneration !== generation || !button.isConnected) return;
        const url = URL.createObjectURL(blob); state.galleryUrls.set(image.filename, url); picture.src = url;
        if (!caption) label.hidden = true;
        if (!el['slideshow-next'].hidden && state.slideshow?.status?.next_filename === image.filename) renderNextPhoto(image.filename);
      } catch { picture.alt = 'Preview unavailable'; }
    }));
  }
}

export function renderPreview() {
  el.preview.src = state.previewMode === 'before' ? state.beforeUrl : state.previewUrl;
  el.preview.alt = state.previewMode === 'before' ? 'Adjusted photo' : 'Preview of the photo in frame colors';
  el['preview-before'].setAttribute('aria-pressed', String(state.previewMode === 'before'));
  el['preview-display'].setAttribute('aria-pressed', String(state.previewMode === 'display'));
}

export function renderImports() {
  el.imports.hidden = !state.imports.length;
  const completed = state.imports.filter(item => item.status === 'Saved').length;
  const failed = state.imports.filter(item => item.error).length;
  el['import-heading'].textContent = state.imports.some(item => item.regenerate) ? 'Updating orientation' : 'Adding photos';
  el['import-summary'].textContent = `${completed} of ${state.imports.length} saved${failed ? ` · ${failed} failed` : ''}. Photos are saved without refreshing the display.`;
  el['import-progress'].max = state.imports.length || 1;
  el['import-progress'].value = completed + failed;
  el['retry-imports'].hidden = !failed || state.importing;
  el['import-list'].replaceChildren(...state.imports.map((item, index) => {
    const row = document.createElement('li');
    const name = document.createElement('span'); name.textContent = photoCaption(item.draft.name) || `Photo ${index + 1}`;
    const status = document.createElement('small'); status.textContent = item.error || item.status;
    row.dataset.error = String(Boolean(item.error)); row.append(name, status); return row;
  }));
}
