import {androidApp} from '../core/platform.js';
import {previewConfig, rememberPreviewConfig} from '../core/preview-profile.js';
import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {allowed} from '../core/operations.js';
import {imageSettings, photoCaption, settingIds} from '../core/settings.js';
import {processPhoto} from '../services/processor.js';
import {saveDraft} from '../services/drafts.js';
import {activity, controls, showView, renderPreview} from './render.js';

export async function useDraft(draft) {
  draft = {...draft, ...imageSettings(draft)};
  // Older drafts had no snapshot. Keep their initial settings as the safest
  // baseline so later local adjustments cannot mask a change on the frame.
  delete draft.editing_finished;
  if (draft.sourceFilename && !draft.sourceSettings) draft.sourceSettings = imageSettings(draft);
  if (draft.blob !== state.draft?.blob) {
    el.preview.hidden = true;
    el['preview-tabs'].hidden = true;
    el['preview-empty'].setAttribute('hidden', '');
    el['editor-heading'].hidden = false;
    el['pick-photo'].textContent = 'Change photo';
    el['pick-photo'].classList.add('secondary');
    el['preview-caption'].hidden = false;
    el.editor.hidden = false; el['photo-actions'].hidden = false;
    showView('editor');
  }
  state.draft = draft;
  if (!state.job) el.activity.hidden = true;
  el['draft-name'].textContent = photoCaption(draft.name);
  for (const id of settingIds) el[id].value = String(draft[id]);
  for (const id of ['saturation', 'brightness', 'contrast']) el[`${id}-value`].value = draft[id];
  prepare();
  try { await saveDraft(draft); }
  catch { activity('Couldn’t save this draft', 'Keep the app open until you save the photo to your frame.', true); }
}

export async function prepare() {
  if (!state.draft || !state.config) return;
  state.processor?.abort();
  const controller = new AbortController(); state.processor = controller;
  const generation = ++state.generation;
  state.prepared = null; state.processing = true; controls();
  el['preview-status'].classList.toggle('visually-hidden', !el.preview.hidden);
  el['preview-status'].textContent = 'Preparing preview…';
  try {
    const data = await processPhoto(state.draft, state.config, controller.signal);
    if (generation !== state.generation) return;
    state.prepared = data;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    if (state.beforeUrl) URL.revokeObjectURL(state.beforeUrl);
    state.previewUrl = URL.createObjectURL(data.dithered);
    state.beforeUrl = URL.createObjectURL(data.adjusted);
    renderPreview(); el.preview.hidden = false;
    el['preview-tabs'].hidden = false;
    el.preview.width = data.width; el.preview.height = data.height;
    el['preview-status'].classList.add('visually-hidden');
    el['preview-status'].textContent = 'Ready.';
  } catch (error) {
    if (generation !== state.generation || error.name === 'AbortError') return;
    el['preview-status'].classList.remove('visually-hidden');
    el['preview-status'].textContent = error.message;
  } finally {
    if (generation === state.generation) {state.processing = false; controls();}
  }
}

export function adjustDraft(id) {
  if (!state.draft || el[id].disabled) return;
  const settings = Object.fromEntries(settingIds.map(key => [key, ['saturation', 'brightness', 'contrast', 'photo_rotation_degrees'].includes(key) ? Number(el[key].value) : el[key].value]));
  useDraft({...state.draft, ...settings});
}

export function choosePreviewProfile() {
  if (!androidApp || state.connected || !allowed(state, 'preview-profile')) return;
  state.config = previewConfig(el['preview-model'].value, el['preview-layout'].value === 'portrait');
  rememberPreviewConfig(state.config);
  prepare();
}
