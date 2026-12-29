import {FAVORITE} from './tags.js';

// The slideshow's status from GET /api/slideshow, in plain words. A frame from
// before tags has no `settings.rotation_tags`, and needs a software update for
// the slideshow controls.
export function slideshowSupported(status) {
  return Array.isArray(status?.settings?.rotation_tags);
}

// A failed first read leaves the version unknown. In that case a photo's own
// tags are enough to offer tagging. An explicit older response takes priority.
export function canShowTags(slideshow) {
  return slideshowSupported(slideshow?.status) || Boolean(slideshow?.error && slideshow.status === undefined);
}

// Older frames don't have tags. Treat broken replies from a tag-aware frame
// as a read failure so they can't replace a working schedule.
export function validateSlideshow(status) {
  if (!slideshowSupported(status)) return status;
  const {rotation_enabled, rotation_interval_hours, rotation_all_photos, rotation_tags} = status.settings;
  if (typeof rotation_enabled !== 'boolean' || typeof rotation_all_photos !== 'boolean'
      || !Number.isInteger(rotation_interval_hours) || rotation_interval_hours < 1 || rotation_interval_hours > 168
      || !rotation_tags.every(tag => typeof tag === 'string')
      || !Number.isSafeInteger(status.matching_count) || !Number.isSafeInteger(status.ready_count)
      || status.ready_count < 0 || status.ready_count > status.matching_count
      || !Number.isSafeInteger(status.next_due_at) || status.next_due_at < 0 || status.next_due_at > 8640000000000000
      || (status.paused_reason != null && typeof status.paused_reason !== 'string')
      || (!status.paused_reason && !status.next_filename)
      || (status.next_filename != null && typeof status.next_filename !== 'string')) {
    throw new Error('The frame returned an invalid slideshow status.');
  }
  return status;
}

const pauses = {
  storage_error: 'The frame couldn’t save the schedule. Change a setting to try again.',
  editing: 'Finish editing on the other device to resume.',
  display_busy: 'This refresh will finish even if you stop.',
  needs_processing: 'Photos need processing. Reconnect and keep the app open to rebuild them.',
  retry_backoff: 'The last refresh failed. The frame will try again in a minute.',
  rescue: 'The frame is showing its WiFi setup card. Reconnect it to resume.',
};

// The frame retains the last display time when stopped. Starting an overdue
// slideshow can change the display immediately, even after editing the interval.
export function describeSlideshow(status, {now = Date.now(), refreshing = false, editing = false, customHours} = {}) {
  const {settings, matching_count: total, ready_count: ready, next_filename: filename, next_due_at: due} = status;
  const {rotation_enabled: enabled, rotation_all_photos: all, rotation_tags: tags} = settings;
  const favorites = !all && tags.length === 1 && tags[0] === FAVORITE;
  const noun = favorites ? 'favorite' : 'photo';
  const count = !total ? (all ? 'No photos on this frame' : favorites ? 'No favorites yet' : 'No matching photos')
    : `${ready < total ? `${ready} of ` : ''}${total} ${noun}${total === 1 ? '' : 's'} ready`;
  const reason = refreshing && enabled ? 'display_busy' : status.paused_reason;
  const paused = enabled && Boolean(reason);
  const state = !enabled ? 'Off' : !paused ? 'On' : reason === 'no_matching_photos' ? 'Waiting' : 'Paused';
  const finish = reason === 'editing' && editing;
  let detail = '', next = '';
  if (finish) {
    detail = 'Editing a photo. Your draft will be kept.';
  } else if (refreshing && !enabled) {
    detail = 'Finishing the current refresh.';
  } else if (reason && reason !== 'disabled' && reason !== 'no_matching_photos') {
    detail = Object.hasOwn(pauses, reason) ? pauses[reason] : `Paused (${reason}).`;
  } else if (!total) {
    detail = all ? 'Add photos to the gallery.' : favorites ? 'Star photos or choose All photos.' : 'Choose another tag or All photos.';
  } else if (!ready) {
    detail = pauses.needs_processing;
  } else if (!enabled && customHours === null) {
    detail = 'Enter 1–168 whole hours.';
  } else {
    // Start also saves a typed interval. A running slideshow keeps its old
    // schedule until Set interval succeeds.
    const when = !enabled && customHours ? due + (customHours - settings.rotation_interval_hours) * 3600000 : due;
    const time = new Date(when).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
    if (!enabled) {
      detail = when <= now ? 'Starting may change the photo right away.' : `First change · ${time} if you start now`;
    } else {
      next = `Next photo · ${when <= now ? 'Due now' : time}`;
    }
  }
  if (paused && filename && reason !== 'display_busy') next = 'Next after the pause';
  return {state, count, detail, next, finish};
}
