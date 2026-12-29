import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {begin, end} from '../core/operations.js';
import {jsonPost} from '../services/frame-client.js';
import {saveDraft} from '../services/drafts.js';
import {controls} from './render.js';
import {refreshSlideshow} from './slideshow.js';

export async function releaseEditLock(remote = state.connected) {
  const lock = state.lock; state.lock = null;
  if (lock) {
    clearInterval(lock.timer);
    if (remote) await jsonPost(lock.base, '/api/unlock-image', {filename: lock.filename, session_id: state.session}).catch(() => {});
  }
  el['lock-notice'].hidden = true;
}

function showLock(lock, message) {
  if (state.lock !== lock) return;
  el['lock-notice'].hidden = false;
  el['lock-notice'].dataset.readOnly = String(!lock.owned);
  el['lock-status'].textContent = message;
  el['retry-edit'].hidden = lock.owned;
  controls();
}

export function lostEditLock(filename) {
  const lock = state.lock;
  if (!lock?.owned || lock.filename !== filename) return;
  clearInterval(lock.timer);
  lock.owned = false;
  showLock(lock, 'Read only. Another editor has this photo open. Your draft is kept on this phone.');
}

export async function acquireEditLock() {
  const draft = state.draft;
  if (!state.connected || draft?.editing_finished || draft?.sourceFrame !== state.frame?.base || !draft?.sourceFilename) return;
  await releaseEditLock();
  const lock = {base: state.frame.base, filename: draft.sourceFilename, owned: false, refreshing: false};
  state.lock = lock;
  const renew = async (refreshOnly) => {
    if (state.lock !== lock || lock.refreshing) return;
    lock.refreshing = true;
    // A tag refusal may have revoked ownership while this renewal was in flight.
    const current = () => state.lock === lock && (!refreshOnly || lock.owned);
    try {
      const result = await jsonPost(lock.base, '/api/lock-image', {filename: lock.filename, session_id: state.session, refresh_only: refreshOnly});
      if (!current()) return;
      lock.owned = result.locked;
      showLock(lock, lock.owned ? 'Editing this photo. Your adjustments stay on this phone until you save.' : 'Read only: another editor has this photo, or your editing session expired.');
    } catch {
      if (!current()) return;
      lock.owned = false;
      showLock(lock, 'Editing connection lost. Your draft is kept on this phone. Reconnect before saving.');
    } finally {lock.refreshing = false;}
    if (!lock.owned) clearInterval(lock.timer);
  };
  await renew(false);
  if (state.lock === lock && lock.owned) lock.timer = setInterval(() => renew(true), 10000);
}

export async function retryEditLock() {
  if (el['retry-edit'].disabled || !state.draft) return;
  begin(state, 'lock'); controls();
  try {
    if (state.draft.editing_finished) {
      state.draft = {...state.draft, editing_finished:false};
      await saveDraft(state.draft).catch(() => {});
    }
    await acquireEditLock();
  } finally {end(state, 'lock'); controls();}
  void refreshSlideshow();
}

export async function finishEditing() {
  if (el['finish-editing'].disabled || !state.lock?.owned) return;
  el['slideshow-message'].textContent = '';
  begin(state, 'lock'); controls();
  const previous = state.draft;
  try {
    // The native pause handler can also save during this write. Give it the
    // finished draft, and keep the lease until the local write succeeds.
    state.draft = {...previous, editing_finished:true};
    await saveDraft(state.draft);
    await releaseEditLock();
  } catch {
    state.draft = previous;
    el['lock-status'].textContent = 'Could not keep your draft. Keep this page open and try again.';
    if (state.view === 'settings') el['slideshow-message'].textContent = el['lock-status'].textContent;
  } finally {end(state, 'lock'); controls();}
  void refreshSlideshow();
}
