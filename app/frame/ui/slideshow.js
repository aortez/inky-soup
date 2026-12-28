import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {allowed, begin, end} from '../core/operations.js';
import {canShowTags, slideshowSupported, validateSlideshow} from '../core/slideshow.js';
import {request, jsonPost} from '../services/frame-client.js';
import {controls, renderSlideshow, renderTags} from './render.js';

export function resetSlideshow() {
  clearTimeout(state.slideshowTimer);
  ++state.slideshowGeneration;
  state.slideshow = null;
  state.slideshowIntervalDirty = false;
  el['slideshow-message'].textContent = '';
}

// Each read scans the Pi's gallery. Poll only when Settings is visible and
// schedule the next read after the previous one finishes.
function watchSlideshow() {
  if (state.view !== 'settings' || !state.connected) return;
  state.slideshowTimer = setTimeout(() => {
    if (state.view !== 'settings' || !state.connected) return;
    if (state.foreground && !document.hidden && !state.busy && !state.connecting) void refreshSlideshow();
    else watchSlideshow();
  }, 30000);
}

export async function refreshSlideshow() {
  const frame = state.frame;
  if (!state.connected || !frame) return;
  clearTimeout(state.slideshowTimer);
  const generation = ++state.slideshowGeneration;
  const previous = state.slideshow?.status;
  let status, error = '';
  try {
    status = validateSlideshow(await request(frame.base, '/api/slideshow'));
  } catch (failure) {
    if (failure.status === 404) status = {};
    else {status = previous; error = `Could not read slideshow status. ${failure.message}`;}
  }
  if (generation !== state.slideshowGeneration || state.frame !== frame || !state.connected) return;
  const wasShowingTags = canShowTags(state.slideshow);
  state.slideshow = {status, error};
  if (wasShowingTags !== canShowTags(state.slideshow)) renderTags();
  renderSlideshow(true);
  watchSlideshow();
}

// Changes only the given settings, so a change made elsewhere to the others stays.
async function changeSlideshow(change) {
  const operation = change.rotation_enabled === false ? 'stop-slideshow' : 'slideshow';
  if (!allowed(state, operation) || !state.connected || state.slideshow?.error || !slideshowSupported(state.slideshow?.status)) return;
  const frame = state.frame;
  ++state.slideshowGeneration;
  begin(state, operation); controls();
  el['slideshow-message'].textContent = '';
  try {await jsonPost(frame.base, '/api/settings/slideshow', change);}
  catch (error) {el['slideshow-message'].textContent = error.message;}
  finally {
    // A lost response may still mean the change was saved. Read it back once.
    if (state.frame === frame) await refreshSlideshow();
    end(state, operation); controls();
  }
}

export async function enableSlideshow() {
  await changeSlideshow({rotation_enabled: el['slideshow-enabled'].checked});
}

export async function changeSlideshowInterval() {
  state.slideshowIntervalDirty = false;
  const hours = Number(el['slideshow-interval'].value);
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    el['slideshow-message'].textContent = 'Choose a whole number of hours from 1 to 168.';
    renderSlideshow(true); return;
  }
  await changeSlideshow({rotation_interval_hours: hours});
}

export async function showAllPhotos() {
  await changeSlideshow({rotation_all_photos: el['slideshow-all'].checked});
}

export async function chooseSlideshowTags(event) {
  const tags = [...el['slideshow-tags'].querySelectorAll('input:checked')].map(box => box.value);
  if (!tags.length) {
    el['slideshow-message'].textContent = 'Choose at least one tag, or show every photo.';
    event.target.checked = true; return;
  }
  await changeSlideshow({rotation_tags: tags});
}
