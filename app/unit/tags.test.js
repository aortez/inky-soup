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

test('slideshow distinguishes a saved interval from a running schedule and describes pauses', () => {
  const status = (paused_reason, more = {}, settings = {}) => ({paused_reason, next_due_at:1000, next_filename:'b.png',
    matching_count:2, ready_count:1, ...more, settings:{rotation_tags:[FAVORITE], rotation_enabled:paused_reason !== 'disabled',
      rotation_all_photos:false, ...settings}});
  for (const [reason, pattern] of [
    ['storage_error', /save the schedule/],
    ['editing', /Finish editing/],
    ['display_busy', /refresh will finish/],
    ['needs_processing', /need processing/],
    ['retry_backoff', /try again/],
    ['rescue', /WiFi/],
    ['new_reason', /new_reason/],
  ]) {
    const paused = describeSlideshow(status(reason));
    assert.equal(paused.state, 'Paused');
    assert.match(paused.detail, pattern);
    assert.equal(paused.count, '1 of 2 favorites ready');
    if (reason === 'display_busy') assert.equal(paused.next, '');
    else assert.match(paused.next, /after the pause/);
    assert.doesNotMatch(paused.next, /Due now/);
  }
  const none = {matching_count:0, ready_count:0, next_filename:null};
  const waiting = describeSlideshow(status('no_matching_photos', none));
  assert.equal(waiting.state, 'Waiting');
  assert.equal(waiting.count, 'No favorites yet');
  assert.match(waiting.detail, /Star photos/);
  assert.equal(describeSlideshow(status('no_matching_photos', none, {rotation_all_photos:true})).count, 'No photos on this frame');
  assert.equal(describeSlideshow(status('disabled', none, {rotation_tags:['kids']})).count, 'No matching photos');
  const off = describeSlideshow(status('disabled'), {now:1000});
  assert.equal(off.state, 'Off');
  assert.equal(off.next, '');
  assert.match(off.detail, /right away/);
  assert.match(describeSlideshow(status('disabled'), {now:999}).detail, /First change/);
  const on = describeSlideshow(status(null), {now:1000});
  assert.equal(on.state, 'On');
  assert.match(on.next, /Next photo.*Due now/);
  const later = describeSlideshow(status(null, {matching_count:1}, {rotation_all_photos:true}), {now:999});
  assert.equal(later.count, '1 photo ready');
  assert.match(later.next, /^Next photo.+[0-9]/);
  assert.doesNotMatch(later.next, /Due now/);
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
