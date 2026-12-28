import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FAVORITE, photoTags, knownTags, typedTags} from '../frame/core/tags.js';
import {slideshowSupported, describeSlideshow, validateSlideshow} from '../frame/core/slideshow.js';

test('photos from a frame before tags have none, and known tags are sorted without duplicates', () => {
  assert.equal(photoTags({filename:'old.png', favorite:true}), null);
  assert.deepEqual(photoTags({tags:[]}), []);
  assert.equal(photoTags({tags:[null]}), null);
  const images = [{tags:['kids', FAVORITE]}, {tags:['beach', 'kids']}, {favorite:true}];
  assert.deepEqual(knownTags(images), ['beach', FAVORITE, 'kids']);
  assert.deepEqual(knownTags(images, ['unused', 'beach']), ['beach', FAVORITE, 'kids', 'unused']);
  // Tags can't contain commas, so a comma separates typed tags.
  assert.deepEqual(typedTags(' Beach, kids ,, '), ['Beach', 'kids']);
  assert.deepEqual(typedTags(' , '), []);
});

test('the slideshow status reads as plain words, from each pause to the next photo', () => {
  const status = (paused_reason, more = {}, settings = {}) => ({paused_reason, next_due_at:1000, next_filename:'b.png',
    matching_count:2, ready_count:1, ...more, settings:{rotation_tags:[FAVORITE], rotation_all_photos:false, ...settings}});
  for (const [reason, text] of [
    ['disabled', 'The slideshow is off.'],
    ['storage_error', 'The frame couldn’t save its schedule. Change a setting to try again.'],
    ['editing', 'Paused while a photo is open for editing. Choose Finish editing on the device that has it open.'],
    ['display_busy', 'Paused while the display refreshes.'],
    ['needs_processing', 'The matching photos need processing. Reconnect and keep the app open to rebuild them.'],
    ['retry_backoff', 'Paused after a failed display. The frame tries again in a minute.'],
    ['rescue', 'Paused while the frame shows its WiFi reconnection card.'],
    // A newer frame can report a reason this app doesn't know.
    ['new_reason', 'Paused (new_reason).'],
  ]) assert.equal(describeSlideshow(status(reason)), `${text} 2 photos to show, 1 ready.`, reason);
  const none = {matching_count:0, ready_count:0, next_filename:null};
  assert.equal(describeSlideshow(status('no_matching_photos', none)), 'No photo has these tags yet. 0 photos to show, 0 ready.');
  assert.equal(describeSlideshow(status('no_matching_photos', none, {rotation_all_photos:true})), 'The frame has no photos yet. 0 photos to show, 0 ready.');
  assert.match(describeSlideshow(status('editing', {}, {rotation_enabled:true}), 1000), /Finish editing.*Next photo: b.png, due now/);
  assert.equal(describeSlideshow(status(null), 1000), 'Next photo: b.png, due now. 2 photos to show, 1 ready.');
  const later = describeSlideshow(status(null, {matching_count:1}), 999);
  assert.match(later, /^Next photo: b\.png, .+\. 1 photo to show, 1 ready\.$/);
  assert.doesNotMatch(later, /due now/);
  assert.equal(slideshowSupported(status(null)), true);
  // Frames from before tags have no slideshow tags, and older ones no status at all.
  for (const older of [null, {}, {settings:{rotation_enabled:false, rotation_interval_hours:24}}]) assert.equal(slideshowSupported(older), false);
});

test('only a valid tag-aware status can enable slideshow writes', () => {
  const settings = {rotation_enabled:true, rotation_interval_hours:24, rotation_all_photos:false, rotation_tags:['favorite']};
  const status = {settings, next_due_at:1000, matching_count:2, ready_count:1, next_filename:'a.png', paused_reason:null};
  assert.equal(validateSlideshow(status), status);
  for (const hours of [1, 168]) validateSlideshow({...status, settings:{...settings, rotation_interval_hours:hours}});
  for (const change of [{rotation_enabled:1}, {rotation_all_photos:null}, {rotation_tags:[{}]},
    ...[0, 169, 1.5, '24', null].map(rotation_interval_hours => ({rotation_interval_hours}))]) {
    assert.throws(() => validateSlideshow({...status, settings:{...settings, ...change}}), /invalid slideshow status/);
  }
  for (const change of [{matching_count:-1}, {ready_count:3}, {ready_count:-1}, {next_due_at:NaN},
    {next_due_at:8640000000000001}, {next_filename:null}, {paused_reason:{}}]) {
    assert.throws(() => validateSlideshow({...status, ...change}), /invalid slideshow status/);
  }
  assert.equal(slideshowSupported(validateSlideshow({settings:{rotation_enabled:true}})), false);
});
