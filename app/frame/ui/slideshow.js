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
  el['slideshow-custom'].hidden = true;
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
  // Keep interval confirmation authoritative while saving the form. Stop
  // never commits an interval, and a display can finish during that request.
  if (state.operation === 'slideshow') return;
  await readSlideshow();
}

async function readSlideshow() {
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
  el['slideshow-message'].textContent = '';
  begin(state, operation); controls();
  try {await jsonPost(frame.base, '/api/settings/slideshow', change);}
  catch (error) {
    if (state.connected && state.frame === frame) el['slideshow-message'].textContent = error.message;
  }
  finally {
    // A lost response may still mean the change was saved. Read it back once.
    if (state.connected && state.frame === frame) {
      await readSlideshow();
      const saved = state.slideshow?.status?.settings;
      const hours = change.rotation_interval_hours ?? (change.rotation_enabled ? el['slideshow-hours'].valueAsNumber : null);
      if (hours && !state.slideshow?.error && saved?.rotation_interval_hours === hours) {
        state.slideshowIntervalDirty = false;
        el['slideshow-custom'].hidden = true;
        renderSlideshow(true);
      }
    }
    end(state, operation); controls();
  }
}

export async function toggleSlideshow() {
  const settings = state.slideshow?.status?.settings;
  if (!settings || el['slideshow-enabled'].disabled) return;
  // A tap on Start while typing must commit the interval and start in one
  // request. Stopping always works, even with an unfinished number.
  const change = {rotation_enabled: !settings.rotation_enabled};
  if (change.rotation_enabled && state.slideshowIntervalDirty) {
    const hours = el['slideshow-hours'];
    if (!hours.reportValidity()) return;
    if (hours.valueAsNumber !== settings.rotation_interval_hours) change.rotation_interval_hours = hours.valueAsNumber;
  }
  await changeSlideshow(change);
}

export async function chooseInterval() {
  const selected = el['slideshow-interval'].value;
  const saved = state.slideshow.status.settings.rotation_interval_hours;
  state.slideshowIntervalDirty = false;
  el['slideshow-custom'].hidden = selected !== 'custom';
  if (selected === 'custom') {
    const hours = el['slideshow-hours'];
    hours.value = saved;
    hours.focus(); hours.select();
  } else if (Number(selected) !== saved) {
    await changeSlideshow({rotation_interval_hours:Number(selected)});
  } else {
    // Selecting the saved frequency cancels the custom first-change preview.
    renderSlideshow();
  }
}

export async function saveCustomInterval() {
  const hours = el['slideshow-hours'];
  if (!hours.reportValidity()) return;
  if (!state.slideshowIntervalDirty || hours.valueAsNumber === state.slideshow.status.settings.rotation_interval_hours) {
    state.slideshowIntervalDirty = false;
    el['slideshow-custom'].hidden = true;
    renderSlideshow(true);
    return;
  }
  await changeSlideshow({rotation_interval_hours:hours.valueAsNumber});
}

export async function chooseSource() {
  await changeSlideshow({rotation_all_photos: el['slideshow-all'].checked});
}

export async function chooseSlideshowTags(event) {
  const tags = [...el['slideshow-tags'].querySelectorAll('input:checked')].map(box => box.value);
  if (!tags.length) {
    el['slideshow-message'].textContent = 'Select at least one tag or choose All photos.';
    event.target.checked = true; return;
  }
  await changeSlideshow({rotation_tags: tags});
}
