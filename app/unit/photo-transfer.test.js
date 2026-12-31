import {test} from 'node:test';
import assert from 'node:assert/strict';
import {imageSettings} from '../frame/core/settings.js';
import {savePhoto} from '../frame/services/frame-client.js';

// Regression: a rotated gallery photo must retain its angle/revision when sent
// by a client that isn't changing the angle, including after a lost API response.
test('photo rotation checkpoint survives an ambiguous response and retries the same operation', async () => {
  const originalFetch = globalThis.fetch;
  const base = 'http://192.168.1.2:8000';
  let draft = {blob:new Blob(['original'], {type:'image/png'}), sourceFrame:base, sourceFilename:'photo.png',
    photo_rotation_degrees:90, photo_rotation_revision:3};
  const prepared = {cache:new Blob(['cache']), thumb:new Blob(['thumb']), dithered:new Blob(['pixels']),
    rotation_revision:7, photo_rotation_degrees:90, photo_rotation_supported:true};
  const rotations = [], uploads = [];
  let fail = true;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/images/photo.png')) return new Response(draft.blob);
    if (url.endsWith('/api/images')) return Response.json([{filename:'photo.png',photo_rotation_degrees:90,photo_rotation_revision:fail ? 3 : 4}]);
    if (url.endsWith('/api/lock-image')) return Response.json({locked:true});
    if (url.endsWith('/api/unlock-image')) return Response.json({unlocked:true});
    if (url.endsWith('/api/settings/photo-rotation')) {
      const body = JSON.parse(options.body); rotations.push(body);
      if (fail) {fail = false; throw new TypeError('response lost');}
      return Response.json({photo_rotation_revision:4});
    }
    if (url.includes('/api/upload-')) {
      uploads.push(options.body);
      return Response.json({success:true});
    }
    throw new Error(`Unexpected request ${url}`);
  };
  const onStored = async ({base,filename,...saved}) => {draft={...draft,...saved,sourceFrame:base,sourceFilename:filename};};
  try {
    await assert.rejects(savePhoto({base,draft,prepared,session:'editor',onStored}), /Cannot reach/);
    assert.equal(draft.pending_photo_rotation.operation_id, rotations[0].operation_id);
    assert.equal(uploads.length, 0);
    await savePhoto({base,draft,prepared,session:'editor',onStored});
    assert.deepEqual(rotations[1], rotations[0]);
    assert.equal(draft.pending_photo_rotation, null);
    assert.equal(draft.photo_rotation_revision, 4);
    assert.equal(uploads.length, 3);
    for (const body of uploads) {
      assert.equal(body.get('photo_rotation_revision'), '4');
      assert.equal(body.get('rotation_revision'), '7');
      assert.equal(body.get('session_id'), 'editor');
    }
  } finally {globalThis.fetch=originalFetch;}
});

for (const [failedStep, retry] of [
  ['upload-cache', 'with further adjustments'],
  ['upload-cache', 'on older firmware'],
  ['upload-cache', 'after a competing save'],
  ['upload-thumb', 'with further adjustments'],
]) {
  test(`retry ${retry} after a lost ${failedStep} reply`, async t => {
    const base = 'http://frame.local:8000';
    const blob = new Blob(['original'], {type:'image/png'});
    const prepared = {cache:blob,thumb:blob,dithered:blob};
    const photo = {filename:'photo.png',original_version:'v1',brightness:0};
    let draft = {blob,sourceFrame:base,sourceFilename:photo.filename,sourceVersion:photo.original_version,
      sourceSettings:imageSettings(photo),brightness:25};
    const onStored = ({base,filename,...saved}) => {draft = {...draft,...saved};};
    const paths = [];
    let interrupted = false;
    t.mock.method(globalThis, 'fetch', async (url, {body}) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/api/lock-image') return Response.json({locked:true});
      if (path === '/api/images') return Response.json([photo]);
      if (path === '/api/upload-cache') {
        photo.brightness = Number(body.get('brightness'));
        photo.needs_processing = true;
        if (retry !== 'on older firmware') photo.cache_operation_id = body.get('cache_operation_id');
      }
      if (!interrupted && path === '/api/' + failedStep) {
        interrupted = true;
        throw new TypeError('Lost response');
      }
      return Response.json({success:true});
    });
    const save = () => savePhoto({base,draft,prepared,session:'app',onStored});
    await assert.rejects(save(), /Cannot reach/);
    assert.equal(paths.at(-1), '/api/unlock-image');
    assert.equal(photo.brightness, 25);
    assert.equal(draft.sourceComplete, false);
    if (failedStep === 'upload-cache') {
      assert.ok(draft.pendingCache.id);
      if (retry !== 'on older firmware') assert.equal(draft.pendingCache.id, photo.cache_operation_id);
    }
    if (retry !== 'on older firmware') draft.brightness = 35;
    if (retry === 'after a competing save') {
      // Even matching values from another writer do not acknowledge our save.
      photo.cache_operation_id = 'another-device';
      await assert.rejects(save(), /adjustments changed/);
      assert.equal(paths.filter(path => path === '/api/upload-cache').length, 1);
      assert.equal(photo.brightness, 25);
      return;
    }
    await save();
    assert.equal(draft.pendingCache, null);
    assert.equal(draft.sourceComplete, true);
    assert.equal(photo.brightness, draft.brightness);
    assert.equal(draft.sourceSettings.brightness, draft.brightness);
    assert.equal(paths.includes('/upload'), false);
    assert.equal(paths.filter(path => path === '/api/unlock-image').length, 2);
  });
}

test('a stale rebuild cannot replace newer adjustments that still need processing', async t => {
  const base = 'http://frame.local:8000';
  const blob = new Blob(['original'], {type:'image/png'});
  const photo = {filename:'saved.png',original_version:'v1',brightness:0,needs_processing:true};
  const snapshot = () => ({blob, sourceFrame:base, sourceFilename:photo.filename, sourceVersion:photo.original_version,
    sourceSettings:imageSettings(photo), ...imageSettings(photo)});
  const uploads = [];
  t.mock.method(globalThis, 'fetch', async (url, {body}) => {
    const path = new URL(url).pathname;
    if (path === '/api/lock-image') return Response.json({locked:true});
    if (path === '/api/images') return Response.json([photo]);
    if (path.startsWith('/api/upload-')) uploads.push(body);
    return Response.json({success:true});
  });
  const rebuild = draft => savePhoto({base,draft,prepared:{cache:blob,thumb:blob,dithered:blob},session:'app',regenerate:true});
  const stale = snapshot();
  photo.brightness = 40;
  photo.cache_operation_id = 'another-device';
  await assert.rejects(rebuild(stale), /adjustments changed/);
  assert.equal(uploads.length, 0);
  await rebuild(snapshot());
  assert.equal(uploads.length, 3);
  assert.equal(uploads[0].get('cache_operation_id'), photo.cache_operation_id);
  assert.ok(uploads.every(body => body.get('brightness') === '40'));
});

test('a rebuild that another device completed during preview skips all pixel writes', async t => {
  const base = 'http://frame.local:8000';
  const draft = {sourceFilename:'saved.png', sourceFrame:base, blob:new Blob(), sourceSettings:imageSettings()};
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path === '/api/lock-image') return Response.json({locked:true});
    if (path === '/api/images') return Response.json([{filename:'saved.png',brightness:70,needs_processing:false}]);
    return Response.json({success:true});
  });
  await savePhoto({base,draft,prepared:{},session:'app',regenerate:true});
  assert.deepEqual(paths,['/api/lock-image','/api/images','/api/unlock-image']);
});
