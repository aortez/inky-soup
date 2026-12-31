import {elements as el} from '../core/dom.js';
import {state, rememberJob} from '../core/state.js';
import {begin, end} from '../core/operations.js';
import {photoCaption} from '../core/settings.js';
import {savePhoto, deletePhoto, PhotoConflictError} from '../services/frame-client.js';
import {localCopy} from '../core/frame-registry.js';
import {saveDraft} from '../services/drafts.js';
import {activity, controls} from './render.js';
import {refreshGallery} from './gallery.js';
import {pollJob} from './jobs.js';
import {refreshSlideshow} from './slideshow.js';

function showConflict(error) {
  activity('Photo changed on the frame', `${error.message} Your draft is still here.`, true);
  el['save-copy'].hidden = false;
  el['save-copy'].scrollIntoView({block:'nearest'});
  void refreshGallery().catch(() => {});
}

export async function storeCurrentPhoto(display, {copy = false} = {}) {
  if (el[display ? 'send' : 'save'].disabled || (copy && (el['save-copy'].hidden || el['save-copy'].disabled))) return;
  begin(state, 'store'); controls();
  el['job-details'].hidden = true; el['retry-status'].hidden = true;
  let revealed = false;
  let copyCreated = false;
  try {
    const result = await savePhoto({base: state.frame.base, draft: copy ? localCopy(state.draft) : state.draft, prepared: state.prepared,
      session: state.session, display,
      onStored: async ({base, filename, ...saved}) => {
        state.draft = {...state.draft, ...saved, sourceDeviceId: state.frame?.id, sourceFrame: base, sourceFilename: filename};
        if (copy && !copyCreated) {
          copyCreated = true;
          state.draft.name = filename;
          el['draft-name'].textContent = photoCaption(filename);
        }
        // The frame may already have committed the original or its settings.
        // Keep the in-memory receipt and finish the transfer even if storage is full.
        await saveDraft(state.draft).catch(() => {});
      },
      onProgress: message => {
        activity(message, '', false, 'busy');
        if (!revealed) {el['send-panel'].scrollIntoView({block: 'nearest'}); revealed = true;}
      }});
    if (display) {rememberJob({...result, deviceId:state.frame?.id, instanceId:state.frame?.instance_id}); pollJob();}
    else {activity(copy ? 'Copy saved.' : 'Photo saved.', 'The display hasn’t changed.', false, 'complete'); refreshGallery().catch(() => {});}
  } catch (error) {
    if (error instanceof PhotoConflictError) showConflict(error);
    else {
      activity('Could not finish saving', error.message, true);
      if (copy && !copyCreated) el['save-copy'].hidden = false;
    }
  } finally {
    end(state, 'store'); controls();
    if (state.view === 'settings') void refreshSlideshow();
  }
}

export async function deleteCurrentPhoto() {
  if (el.delete.disabled) return;
  begin(state, 'delete'); controls();
  try {
    const deleted = await deletePhoto(state.frame.base, state.draft, state.session);
    state.draft = localCopy(state.draft);
    await saveDraft(state.draft).catch(() => {});
    activity('Photo deleted from the frame.', deleted.warnings?.length ? 'The original was deleted, but some saved versions could not be removed.' : 'You can still edit this photo here.');
    await refreshGallery();
  } catch (error) {
    if (error instanceof PhotoConflictError) showConflict(error);
    else activity('Could not delete photo', error.message, true);
  } finally {
    end(state, 'delete'); controls();
    if (state.view === 'editor') el['send-panel'].scrollIntoView({block:'nearest'});
  }
}
