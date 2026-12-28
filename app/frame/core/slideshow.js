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
  disabled: 'The slideshow is off.',
  storage_error: 'The frame couldn’t save its schedule. Change a setting to try again.',
  editing: 'Paused while a photo is open for editing. Choose Finish editing on the device that has it open.',
  display_busy: 'Paused while the display refreshes.',
  needs_processing: 'The matching photos need processing. Reconnect and keep the app open to rebuild them.',
  retry_backoff: 'Paused after a failed display. The frame tries again in a minute.',
  rescue: 'Paused while the frame shows its WiFi reconnection card.',
};

const photos = count => `${count} ${count === 1 ? 'photo' : 'photos'}`;

export function describeSlideshow(status, now = Date.now()) {
  const reason = status.paused_reason;
  let summary = '';
  if (reason === 'no_matching_photos') {
    summary = status.settings.rotation_all_photos ? 'The frame has no photos yet.' : 'No photo has these tags yet.';
  } else if (reason) {
    // A newer frame can report a reason this app doesn't know.
    summary = Object.hasOwn(pauses, reason) ? pauses[reason] : `Paused (${reason}).`;
  }
  if (status.next_filename && (!reason || status.settings.rotation_enabled)) {
    const due = status.next_due_at <= now ? 'due now' : new Date(status.next_due_at)
      .toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    summary += `${summary ? ' ' : ''}Next photo: ${status.next_filename}, ${due}.`;
  }
  return `${summary} ${photos(status.matching_count)} to show, ${status.ready_count} ready.`;
}
