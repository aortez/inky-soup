import {test, expect} from '@playwright/test';
import {fixturePhoto} from './helpers/photo.js';

const base = 'http://192.168.50.2:8000';
const config = {model: 'impression-5.7', width: 600, height: 448, physical_width: 600, physical_height: 448,
  thumb_width: 150, thumb_height: 112, rotation_revision: 0, orientation_test_supported:true};

async function openPhoto(page) {
  await page.locator('#gallery-tab').click(); await page.getByRole('button',{name:'saved.png',exact:true}).click();
  await expect(page.locator('#preview-status')).toContainText('Ready.');
}

async function tagFrame(page, options = {}) {
  const native = test.info().project.metadata.android;
  if (native) await page.addInitScript(() => {
    // Exercise the bundled transport's body/response protocol without native hardware.
    const files = new Map(); let counter = 0; const listeners = {};
    window.setActive = isActive => listeners.appStateChange?.({isActive});
    const methods = ['select', 'create', 'append', 'request', 'read', 'release', 'cancel', 'discover', 'removeListener'];
    window.Capacitor = {
      PluginHeaders: ['FrameTransport', 'FrameDiscovery', 'FrameBle', 'App'].map(name => ({name,
        methods: [...methods.map(name => ({name, rtype: 'promise'})), {name: 'addListener', rtype: 'callback'}]})),
      nativeCallback(plugin, method, args, callback) {listeners[args.eventName] = callback; return args.eventName;},
      async nativePromise(plugin, method, args) {
        if (plugin !== 'FrameTransport') return {};
        if (method === 'create') {const id = String(++counter); files.set(id, new Uint8Array()); return {id};}
        if (method === 'append') {
          const previous = files.get(args.id), chunk = Uint8Array.from(atob(args.data), c => c.charCodeAt(0));
          const bytes = new Uint8Array(previous.length + chunk.length); bytes.set(previous); bytes.set(chunk, previous.length);
          files.set(args.id, bytes); return {};
        }
        if (method === 'request') {
          const response = await fetch(`${location.origin}/__frame__${args.path}`, {method: args.method,
            headers: args.contentType ? {'Content-Type': args.contentType} : {}, body: files.get(args.bodyId)});
          const bytes = new Uint8Array(await response.arrayBuffer()), id = String(++counter); files.set(id, bytes);
          return {id, size: bytes.length, status: response.status, contentType: response.headers.get('content-type')};
        }
        if (method === 'read') return {data: btoa(String.fromCharCode(...files.get(args.id).slice(args.offset, args.offset + 65536)))};
        if (method === 'release') files.delete(args.id);
        return {};
      },
    };
  });
  const images = options.images || [{filename:'beach.png', thumb_ready:true, tags:['beach', 'favorite']}, {filename:'saved.png', thumb_ready:true, tags:['kids']}];
  const settings = {rotation_enabled:false, rotation_interval_hours:24, rotation_all_photos:false, rotation_tags:['favorite'],
    rotation_anchor_at:Date.now(), last_rotated_filename:null, last_flash_source:null};
  const frame = {images, settings, locked:false, ...options};
  if (frame.older) for (const image of images) {image.favorite = image.tags.includes('favorite'); delete image.tags;}
  const status = () => {
    const matching = images.filter(image => settings.rotation_all_photos || image.tags.some(tag => settings.rotation_tags.includes(tag)));
    const ready = matching.filter(image => !image.needs_processing);
    return {settings:{...settings}, next_due_at:settings.rotation_anchor_at + settings.rotation_interval_hours * 3600000,
      paused_reason:frame.pause || (!settings.rotation_enabled ? 'disabled' : frame.locked ? 'editing'
        : !matching.length ? 'no_matching_photos' : !ready.length ? 'needs_processing' : null),
      next_filename:ready[0]?.filename ?? null, matching_count:matching.length, ready_count:ready.length};
  };
  let source;
  const requests = [];
  const handle = async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace(/^\/__frame__/, '');
    const body = request.headers()['content-type']?.includes('application/json') ? request.postDataJSON() : null;
    requests.push({path, body});
    const fail = (message, status = 500) => route.fulfill({status, json:{success:false, message}});
    let result = {success:true};
    if (path.startsWith('/images/')) return route.fulfill({contentType:'image/png', body:frame.replacement || source});
    if (path === '/api/device') result = {id:'a'.repeat(32), instance_id:'b'.repeat(32), name:'Test frame', api_version:1, capabilities:['device-identity-v1']};
    else if (path === '/api/display-config') result = config;
    else if (path === '/api/images') {
      result = structuredClone(images);
      if (frame.holdGallery) {
        const hold = frame.holdGallery; frame.holdGallery = null;
        if (await hold() === 'fail') return fail('Old gallery failed');
      }
    } else if (path === '/upload') {
      if (frame.holdUpload) await frame.holdUpload();
      const filename = /filename="([^"]+)"/.exec(request.postData())[1];
      images.push({filename,thumb_ready:true,tags:[]});
      result = {success:true,filename};
    } else if (path === '/api/lock-image') {
      if (body.refresh_only && frame.holdRenewal) {
        await frame.holdRenewal();
        return fail('Renewal failed');
      }
      frame.locked = !frame.denyLock;
      result = {locked:frame.locked};
    } else if (path === '/api/unlock-image') frame.locked = false;
    else if (path === '/api/slideshow') {
      if (frame.older === 'slideshow') return fail('Not found', 404);
      if (frame.failStatus) return fail('Temporarily unavailable', 503);
      result = frame.older ? {settings:{rotation_enabled:false, rotation_interval_hours:24}, paused_reason:'disabled'} : status();
      if (frame.holdStatus) {const hold = frame.holdStatus; frame.holdStatus = null; await hold();}
    } else if (path === '/api/settings/tags') {
      if (frame.refusal) return fail(frame.refusal, 409);
      const image = images.find(item => item.filename === body.filename);
      const kept = image.tags.filter(tag => !(body.remove || []).includes(tag));
      image.tags = [...new Set([...kept, ...(body.add || []).map(tag => tag.trim().toLowerCase())])].sort();
      if (frame.loseTagResponse) return fail('Response lost after saving');
      result = {success:true, filename:image.filename, tags:image.tags};
    } else if (path === '/api/settings/slideshow') {
      if (frame.holdSave) await frame.holdSave();
      if (frame.failSave) return fail('Storage is full');
      Object.assign(settings, body);
      if (frame.loseSaveResponse) return fail('Could not confirm save');
      result = {success:true, settings};
    } else if (path === '/flash' || path === '/api/flash-test-card') result = {success:true, job_id:1};
    else if (path === '/api/flash/status/1') {
      if (frame.failJob) return fail('Frame unreachable', 503);
      result = {filename:'saved.png', created_at:100, status:frame.jobStatus || 'Flashing'};
    }
    else if (!path.startsWith('/api/upload-')) throw new Error(`Unexpected frame request ${path}`);
    return route.fulfill({json:result});
  };
  await page.route(native ? '**/__frame__/**' : `${base}/**`, handle);
  await page.goto(native ? '/' : '/frame/'); source = (await fixturePhoto(page)).buffer;
  if (native) await page.locator('#manual-address summary').click();
  await page.locator('#address').fill(base); await page.locator('#connect').click();
  await expect(page.locator('#frame-detail')).toContainText('Connected');
  frame.requests = requests;
  frame.calls = path => requests.filter(request => request.path === path).map(request => request.body);
  await expect.poll(() => frame.calls('/api/slideshow').length).toBe(1);
  return frame;
}

async function screenshot(page, name) {
  if (test.info().project.metadata.android) return;
  const path = `docs/screenshots/frame-${name}.png`;
  if (name === 'slideshow-settings') {
    const card = page.locator('#slideshow-card');
    await card.evaluate(node => node.scrollIntoView({block:'center'}));
    await card.screenshot({path});
  } else if (name.startsWith('slideshow-')) {
    await page.screenshot({path});
  } else {
    await page.evaluate(() => scrollTo({top:0, behavior:'instant'}));
    await page.screenshot({path, fullPage:true, style:'.bottom-nav { position: static; }'});
  }
}

const chips = page => page.locator('#tag-list button').evaluateAll(buttons => buttons.map(button => button.dataset.tag));
const star = (page, filename) => page.getByRole('button', {name:`Favorite ${filename}`, exact:true});

test('the editor starts with a photo picker and keeps saving separate from displaying', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  const frame = await tagFrame(page, {images:[]});
  await expect(page.locator('#connection > summary')).toContainText('Connected frame · 5.7″');
  await expect(page.locator('#editor-heading')).toBeHidden();
  await expect(page.locator('#photo-actions')).toBeHidden();
  await expect(page.locator('#pick-saved')).toBeHidden();
  await expect(page.locator('#preview-caption')).toBeHidden();
  const picker = page.getByRole('button', {name:'Select a photo', exact:true});
  await expect(picker).toBeInViewport({ratio:1});
  await expect(page.locator('#preview-empty')).toBeVisible();
  await page.locator('#gallery-tab').click();
  await expect(page.locator('#gallery-empty')).toHaveText('No photos on this frame yet.');
  await expect(page.getByRole('button', {name:'Upload photos'})).toBeEnabled();
  await page.locator('#home').click();
  const selection = page.waitForEvent('filechooser');
  await picker.click();
  await (await selection).setFiles(await fixturePhoto(page));
  await expect(page.getByRole('button', {name:'Change photo'})).toBeVisible();
  await expect(page.locator('#editor-heading')).toBeVisible();
  await expect(page.locator('#preview-empty')).toBeHidden();
  await expect(page.locator('#draft-status')).toHaveText('Not saved to frame');
  await expect(page.locator('#preview-display')).toHaveText('Frame preview');
  const save = page.getByRole('button', {name:'Save only'});
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport({ratio:1});
  await expect(page.getByRole('button', {name:'Save & display'})).toBeInViewport({ratio:1});
  expect(frame.calls('/upload')).toHaveLength(0);
  let release;
  frame.holdUpload = () => new Promise(resolve => {release = resolve;});
  await save.click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await expect(page.locator('#activity-title')).toHaveText('Saving to frame…');
  await expect(page.locator('#activity-detail')).toBeEmpty();
  await expect(page.locator('#send-progress')).toBeInViewport();
  release();
  await expect(page.locator('#activity-title')).toHaveText('Photo saved.');
  await expect(page.locator('#activity-detail')).toHaveText('The display hasn’t changed.');
  await expect(page.locator('#draft-status')).toBeHidden();
  expect(frame.calls('/upload')).toHaveLength(1);
  expect(frame.calls('/flash')).toHaveLength(0);
});

test('a gallery photo opens at the preview, including on narrow phones', async ({page}) => {
  await page.setViewportSize({width:320, height:640});
  await tagFrame(page);
  await page.getByRole('button', {name:'Choose from frame'}).click();
  await page.getByRole('button', {name:'saved.png',exact:true}).click();
  await expect(page.locator('#send')).toBeEnabled();
  await expect(page.locator('#pick-saved')).toBeHidden();
  await expect(page.locator('#draft-status')).toBeHidden();
  await expect(page.locator('#preview')).toBeInViewport({ratio:1});
  expect(await page.locator('#save').evaluate(button => button.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(await page.locator('.bottom-nav').evaluate(nav => nav.getBoundingClientRect().top));
});

test('generated filenames stay out of captions while thumbnails and favorite controls keep their identity', async ({page}) => {
  const filename = '1587b580-5d04-4358-8287-2f39892144cd.png';
  const images = [{filename, thumb_ready:true, tags:['favorite']}, {filename:'Garden.jpg', thumb_ready:true, tags:[]}];
  const frame = await tagFrame(page, {images});
  await page.locator('#pick-saved').click();
  const photo = page.getByRole('button', {name:'Photo 2', exact:true});
  await expect(photo.locator('img')).toHaveAttribute('src', /^blob:/);
  const source = await photo.locator('img').getAttribute('src');
  await expect(photo.locator('span')).toBeHidden();
  await expect(page.getByRole('button', {name:'Garden.jpg', exact:true})).toBeVisible();
  await expect(star(page, 'Photo 2')).toHaveAttribute('aria-pressed', 'true');
  frame.settings.rotation_enabled = true;
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-thumb')).toBeVisible();
  await expect(page.locator('#slideshow-thumb')).toHaveAttribute('src', source);
  await expect(page.locator('#slideshow-filename')).toBeEmpty();
  await page.locator('#gallery-tab').click();
  await star(page, 'Photo 2').click();
  await expect(star(page, 'Photo 2')).toHaveAttribute('aria-pressed', 'false');
  expect(frame.calls('/api/settings/tags')[0].filename).toBe(filename);
});

test('the editor adds, removes and stars tags, and the gallery stars photos and filters them by tag', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await page.clock.install();
  const frame = await tagFrame(page); await openPhoto(page);
  expect(await chips(page)).toEqual(['kids']);
  expect(await page.locator('#tag-suggestions option').evaluateAll(options => options.map(option => option.value))).toEqual(['beach']);
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#favorite').click(); await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#tag-input').fill('Sunset, Beach '); await page.locator('#add-tag').click();
  await expect.poll(() => chips(page)).toEqual(['beach', 'kids', 'sunset']);
  await expect(page.locator('#tag-input')).toHaveValue('');
  await screenshot(page, 'photo-tags');
  // Idle time in the editor doesn't claim the photo or steal focus.
  await page.getByRole('button', {name:'Remove tag kids'}).focus();
  await page.clock.fastForward(11000);
  expect(frame.calls('/api/lock-image')).toHaveLength(0);
  await expect(page.getByRole('button', {name:'Remove tag kids'})).toBeFocused();
  await page.getByRole('button', {name:'Remove tag kids'}).click();
  await expect.poll(() => chips(page)).toEqual(['beach', 'sunset']);
  await page.locator('#gallery-tab').click();
  await expect(star(page, 'saved.png')).toHaveAttribute('aria-pressed', 'true');
  await star(page, 'beach.png').click(); await expect(star(page, 'beach.png')).toHaveAttribute('aria-pressed', 'false');
  await screenshot(page, 'gallery-tags');
  expect(frame.calls('/api/lock-image')).toHaveLength(0);
  const session = frame.calls('/api/settings/tags')[0].session_id;
  expect(session).toBeTruthy();
  expect(frame.calls('/api/settings/tags')).toEqual([
    {filename:'saved.png', session_id:session, add:['favorite']},
    {filename:'saved.png', session_id:session, add:['Sunset', 'Beach']},
    {filename:'saved.png', session_id:session, remove:['kids']},
    {filename:'beach.png', session_id:session, remove:['favorite']},
  ]);
  const shown = () => page.locator('#gallery .gallery-item:visible').evaluateAll(items => items.map(item => item.dataset.filename));
  expect(await page.locator('#gallery-filter option').evaluateAll(options => options.map(option => option.value))).toEqual(['', 'beach', 'favorite', 'sunset']);
  await page.locator('#gallery-filter').selectOption('sunset'); await expect.poll(shown).toEqual(['saved.png']);
  await page.locator('#gallery-filter').selectOption('beach'); await expect.poll(shown).toEqual(['saved.png', 'beach.png']);
  await page.locator('#gallery-filter').selectOption('favorite'); await expect.poll(shown).toEqual(['saved.png']);
  await star(page, 'saved.png').click();
  await expect(page.locator('#gallery-empty')).toHaveText('No photo has the tag “favorite”.');
  await page.locator('#gallery-filter').selectOption(''); await expect.poll(shown).toEqual(['saved.png', 'beach.png']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Tags change no pixels, so nothing is rebuilt or displayed.
  expect(frame.requests.filter(request => request.path === '/flash' || request.path === '/upload' || request.path.startsWith('/api/upload-'))).toHaveLength(0);
});

test('a refused tag change can be retried without disabling local adjustments', async ({page}) => {
  const frame = await tagFrame(page, {denyLock:true}); await openPhoto(page);
  await expect(page.getByRole('button', {name:'Remove tag kids'})).toBeEnabled();
  frame.refusal = 'Another editor has this photo open';
  await page.locator('#favorite').click();
  await expect(page.locator('#tag-status')).toContainText('Another device is updating');
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#save')).toBeEnabled();
  await expect(page.locator('#tag-input')).toBeEnabled();
  await page.locator('#gallery-tab').click(); await star(page, 'beach.png').click();
  await expect(page.locator('#gallery-status')).toContainText('Another device is updating');
  await expect(star(page, 'beach.png')).toHaveAttribute('aria-pressed', 'true');
  expect(frame.images.map(image => image.tags)).toEqual([['beach', 'favorite'], ['kids']]);
  // A change the frame accepts clears the refusal.
  frame.refusal = null; await page.locator('#choose-tab').click();
  await page.locator('#favorite').click();
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#tag-status')).toHaveText('');
});

test('six favorites and an hourly interval stay off until Start, then Stop keeps both settings', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  const images = Array.from({length:10}, (_, i) => ({filename:`Garden-${i + 1}.jpg`, thumb_ready:true, tags:i < 6 ? ['favorite'] : []}));
  const frame = await tagFrame(page, {images});
  frame.settings.rotation_anchor_at = Date.now() - 2 * 3600000;
  await page.locator('#gallery-tab').click();
  await expect(page.locator('#gallery .star')).toHaveCount(10);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.locator('#settings-tab').click();
  const start = page.getByRole('button', {name:'Start slideshow'});
  const stop = page.getByRole('button', {name:'Stop slideshow'});
  const interval = page.getByLabel('Frequency', {exact:true});
  await expect(page.getByRole('radio', {name:/Favorites/})).toBeChecked();
  await expect(page.locator('#slideshow-tags')).toBeHidden();
  await interval.selectOption('1');
  await expect(start).toBeEnabled();
  await expect(start).toBeInViewport();
  await expect(page.locator('#slideshow-state')).toHaveText('Off');
  await expect(page.locator('#slideshow-count')).toHaveText('6 favorites ready');
  await expect(page.locator('#slideshow-status')).toContainText('right away');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_interval_hours:1}]);
  await screenshot(page, 'slideshow-off');
  await start.click();
  await expect(stop).toBeEnabled();
  await expect(page.locator('#slideshow-state')).toHaveText('On');
  await expect(page.locator('#slideshow-detail')).toBeHidden();
  await expect(page.locator('#slideshow-next')).toContainText('Due now');
  frame.settings.rotation_anchor_at = Date.now();
  await page.getByRole('button', {name:'Refresh slideshow status'}).click();
  await expect(page.locator('#slideshow-next')).not.toContainText('Due now');
  await expect(page.locator('#slideshow-next')).toContainText('Garden-1.jpg');
  await expect(page.locator('#slideshow-thumb')).toBeVisible();
  expect(await page.locator('#slideshow-thumb').getAttribute('src')).toBe(await page.locator('#gallery .gallery-item[data-filename="Garden-1.jpg"] img').getAttribute('src'));
  await screenshot(page, 'slideshow-on');
  await stop.click();
  await expect(start).toBeEnabled();
  await expect(interval).toHaveValue('1');
  await expect(page.locator('#slideshow-state')).toHaveText('Off');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_interval_hours:1}, {rotation_enabled:true}, {rotation_enabled:false}]);
  expect(frame.calls('/flash')).toHaveLength(0);
});

test('an empty Favorites selection explains how to get started and recovers after starring a photo', async ({page}) => {
  await page.setViewportSize({width:360, height:800});
  const frame = await tagFrame(page, {images:[{filename:'rose.png', thumb_ready:true, tags:[]}]});
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-count')).toHaveText('No favorites yet');
  await expect(page.locator('#slideshow-status')).toContainText('Star photos');
  await screenshot(page, 'slideshow-empty');
  await page.getByRole('radio', {name:'All photos'}).check();
  await expect(page.locator('#slideshow-count')).toHaveText('1 photo ready');
  await expect(page.locator('#slideshow-gallery')).toBeHidden();
  await page.getByRole('radio', {name:/Favorites/}).check();
  await expect(page.locator('#slideshow-count')).toHaveText('No favorites yet');
  await page.getByRole('button', {name:'Start slideshow'}).click();
  await expect(page.locator('#slideshow-state')).toHaveText('Waiting');
  await page.getByRole('button', {name:'Open gallery'}).click();
  await star(page, 'rose.png').click();
  await expect(star(page, 'rose.png')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-state')).toHaveText('On');
  await expect(page.locator('#slideshow-count')).toHaveText('1 favorite ready');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_all_photos:true}, {rotation_all_photos:false}, {rotation_enabled:true}]);
});

test('Start saves valid custom hours in one request and an incomplete edit never blocks Stop', async ({page}) => {
  const frame = await tagFrame(page);
  frame.settings.rotation_anchor_at = Date.now() - 6 * 3600000;
  await page.locator('#settings-tab').click();
  const interval = page.locator('#slideshow-interval');
  const hours = page.locator('#slideshow-hours');
  const action = page.locator('#slideshow-enabled');
  await interval.selectOption('custom');
  await expect(page.locator('#slideshow-detail')).toContainText('First change');
  await hours.fill('0'); await action.click();
  await expect(page.locator('#slideshow-detail')).toContainText('1–168 whole hours');
  expect(frame.calls('/api/settings/slideshow')).toHaveLength(0);
  await hours.fill('5');
  await expect(page.locator('#slideshow-detail')).toContainText('right away');
  await interval.selectOption('24');
  await expect(page.locator('#slideshow-detail')).toContainText('First change');
  await interval.selectOption('custom');
  await hours.fill('5');
  await action.click();
  await expect(action).toHaveText('Stop slideshow');
  await expect(hours).toBeHidden();
  await expect(interval).toHaveValue('5');
  await expect(interval.locator('option:checked')).toHaveText('Every 5 hours');
  await interval.selectOption('custom');
  await hours.fill(''); await action.click();
  await expect(action).toHaveText('Start slideshow');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_enabled:true, rotation_interval_hours:5}, {rotation_enabled:false}]);
  await hours.fill('5'); await action.click();
  await expect(hours).toBeHidden();
  expect(frame.calls('/api/settings/slideshow').at(-1)).toEqual({rotation_enabled:true});
});

test('Settings turns the slideshow on, sets its interval and photos, and says what comes next', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  const frame = await tagFrame(page);
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-state')).toHaveText('Off');
  await expect(page.locator('#slideshow-count')).toHaveText('1 favorite ready');
  await expect(page.getByRole('button', {name:'Start slideshow'})).toBeInViewport();
  const interval = page.locator('#slideshow-interval');
  await expect(interval).toHaveValue('24');
  const choices = () => page.locator('#slideshow-tags input').evaluateAll(boxes => boxes.map(box => [box.value, box.checked, box.disabled]));
  expect(await choices()).toEqual([['beach', false, false], ['favorite', true, false], ['kids', false, false]]);
  await page.getByRole('button', {name:'Start slideshow'}).click();
  await expect(page.locator('#slideshow-state')).toHaveText('On');
  await expect(page.locator('#slideshow-next')).toContainText('beach.png');
  await interval.selectOption('6');
  await expect(interval).toBeEnabled();
  expect(frame.settings.rotation_interval_hours).toBe(6);
  const box = tag => page.locator('#slideshow-tags').getByLabel(tag, {exact:true});
  await box('kids').check();
  await expect(page.locator('#slideshow-status')).toContainText('2 photos ready');
  await box('★ Favorites').uncheck();
  await expect(page.locator('#slideshow-status')).toContainText('saved.png');
  await screenshot(page, 'slideshow-settings');
  // The last tag can't be left out, since the slideshow needs one unless it shows every photo.
  await box('kids').click();
  await expect(page.locator('#slideshow-message')).toHaveText('Select at least one tag or choose All photos.');
  await expect(box('kids')).toBeChecked();
  await page.locator('#slideshow-all').check();
  // Waits for the status read after the change, since every input is disabled while it's sent.
  await expect(page.locator('#slideshow-status')).toContainText('2 photos ready');
  expect(await choices()).toEqual([['beach', false, true], ['favorite', false, true], ['kids', true, true]]);
  // Each change sends only its own setting, so one made elsewhere to the others stays.
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_enabled:true}, {rotation_interval_hours:6},
    {rotation_tags:['favorite', 'kids']}, {rotation_tags:['kids']}, {rotation_all_photos:true}]);
  // Connecting again while Settings is open shows a change made elsewhere.
  frame.settings.rotation_interval_hours = 12;
  await page.locator('#connection > summary').click(); await page.locator('#connect').click();
  await expect(interval).toHaveValue('12');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const older of ['tags', 'slideshow']) {
  test(`a frame from before ${older === 'tags' ? 'tags' : 'the slideshow'} shows an update note instead of tag and slideshow controls`, async ({page}) => {
    await tagFrame(page, {older}); await openPhoto(page);
    await expect(page.locator('#photo-tags')).toBeHidden();
    await page.locator('#gallery-tab').click();
    await expect(page.locator('#gallery .gallery-photo')).toHaveCount(2);
    await expect(page.locator('#gallery .star:visible')).toHaveCount(0);
    await expect(page.locator('#gallery-filter')).toBeHidden();
    await page.locator('#settings-tab').click();
    await expect(page.locator('#slideshow-status')).toHaveText('Update your frame software to use the slideshow and tags.');
    await expect(page.locator('#slideshow-controls')).toBeHidden();
  });
}

test('an open photo and a restored local draft leave the slideshow running', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await page.clock.install();
  const frame = await tagFrame(page);
  frame.settings.rotation_enabled = true;
  await openPhoto(page);
  await expect(page.locator('#draft-status')).toBeHidden();
  await page.locator('#brightness').fill('25'); await page.locator('#brightness').dispatchEvent('change');
  await expect(page.locator('#save')).toBeEnabled();
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-state')).toHaveText('On');
  await page.clock.fastForward(61000);
  await expect(page.locator('#slideshow-next')).toContainText('beach.png');
  await page.reload(); await expect(page.locator('#frame-detail')).toContainText('Connected');
  await expect(page.locator('#brightness')).toHaveValue('25');
  await expect(page.locator('#draft-status')).toHaveText('Unsaved changes');
  await expect(page.locator('#draft-status')).toBeVisible();
  await expect(page.locator('#preview-status')).toContainText('Ready.');
  await screenshot(page, 'draft');
  for (const id of ['brightness', 'favorite', 'delete', 'send', 'save']) await expect(page.locator(`#${id}`)).toBeEnabled();
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-state')).toHaveText('On');
  await expect(page.getByRole('button', {name:/Finish editing|Resume editing/})).toHaveCount(0);
  expect(frame.calls('/api/lock-image')).toHaveLength(0);
  await page.getByRole('button', {name:'Edit',exact:true}).click();
  await page.locator('#save').click();
  await expect(page.locator('#activity-title')).toHaveText('Photo saved.');
  await expect(page.locator('#draft-status')).toBeHidden();
  await page.clock.fastForward(31000);
  expect(frame.calls('/api/lock-image')).toHaveLength(1);
  expect(frame.calls('/api/unlock-image')).toEqual(frame.calls('/api/lock-image'));
  expect(frame.locked).toBe(false);
  expect(frame.calls('/flash')).toHaveLength(0);
});

test('Save a copy preserves both versions after a conflicting display request', async ({page}) => {
  const frame = await tagFrame(page); await openPhoto(page);
  await page.locator('#fit').selectOption('cover');
  frame.images[1].brightness = 40;
  await page.locator('#send').click();
  await expect(page.locator('#activity-title')).toHaveText('Photo changed on the frame');
  await expect(page.locator('#save-copy')).toBeVisible();
  expect(frame.locked).toBe(false);
  expect(frame.calls('/api/upload-cache')).toHaveLength(0);
  frame.denyLock = true;
  await page.locator('#save-copy').click();
  await expect(page.locator('#activity-title')).toHaveText('Could not finish saving');
  await expect(page.locator('#save-copy')).toBeVisible();
  expect(frame.images).toHaveLength(2);
  frame.denyLock = false;
  await page.locator('#save-copy').click();
  await expect(page.locator('#activity-title')).toHaveText('Copy saved.');
  expect(frame.images[1].brightness).toBe(40);
  expect(frame.images).toHaveLength(3);
  const copy = frame.images[2].filename;
  expect(frame.calls('/api/lock-image').at(-1).filename).toBe(copy);
  await expect(page.locator('#draft-name')).toBeEmpty();
  await page.locator('#delete').click();
  await expect(page.locator('#delete-name')).toBeEmpty();
  await expect(page.locator('#delete-preview')).toBeVisible();
  await expect(page.locator('#delete-preview')).toHaveJSProperty('naturalWidth', config.width);
  await page.locator('#cancel-delete').click();
  expect(frame.calls('/api/upload-dithered')).toHaveLength(1);
  expect(frame.calls('/flash')).toHaveLength(0);
  expect(frame.locked).toBe(false);
});

for (const changed of [false,true]) {
  test(`an offline adjustment reconnects and ${changed ? 'detects a concurrent edit' : 'saves without pausing the slideshow'}`, async ({page}) => {
    const frame = await tagFrame(page, {failSave:true});
    frame.settings.rotation_enabled = true;
    await openPhoto(page);
    await page.locator('#settings-tab').click();
    await expect(page.locator('#slideshow-state')).toHaveText('On');
    await page.locator('#slideshow-interval').selectOption('12');
    await expect(page.locator('#slideshow-message')).toHaveText('Storage is full');
    await expect(page.locator('#slideshow-enabled')).toBeEnabled();
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.locator('#slideshow-message')).toBeEmpty();
    await expect(page.locator('#slideshow-detail')).toContainText('Connect your frame');
    await page.locator('#choose-tab').click();
    await page.locator('#brightness').fill('25');
    await page.locator('#brightness').dispatchEvent('change');
    await expect(page.locator('#save')).toBeDisabled();
    if (changed) frame.images[1].brightness = 40;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.locator('#save')).toBeEnabled();
    await expect(page.locator('#brightness')).toHaveValue('25');
    await page.locator('#settings-tab').click();
    await expect(page.locator('#slideshow-state')).toHaveText('On');
    expect(frame.calls('/api/lock-image')).toHaveLength(0);
    await page.locator('#choose-tab').click();
    await page.locator('#save').click();
    await expect(page.locator('#activity-title')).toHaveText(changed ? 'Photo changed on the frame' : 'Photo saved.');
    expect(frame.calls('/api/upload-cache')).toHaveLength(changed ? 0 : 1);
    expect(frame.locked).toBe(false);
    expect(frame.settings.rotation_enabled).toBe(true);
  });
}

test('older frames detect a replaced original even with the same byte length', async ({page}) => {
  const frame = await tagFrame(page); await openPhoto(page);
  frame.replacement = Buffer.from((await fixturePhoto(page)).buffer);
  frame.replacement[frame.replacement.length - 1] ^= 1;
  await page.locator('#save').click();
  await expect(page.locator('#activity-detail')).toContainText('original photo was replaced');
  expect(frame.locked).toBe(false);
  expect(frame.calls('/api/upload-cache')).toHaveLength(0);
});

test('a photo update on another device explains the temporary pause', async ({page}) => {
  const frame = await tagFrame(page, {locked:true});
  frame.settings.rotation_enabled = true;
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-state')).toHaveText('Paused');
  await expect(page.locator('#slideshow-detail')).toContainText('photo update');
  await expect(page.locator('#slideshow-enabled')).toHaveText('Stop slideshow');
  expect(frame.calls('/api/unlock-image')).toHaveLength(0);
});

test('an unavailable first status still allows tagging photos that report tags', async ({page}) => {
  const frame = await tagFrame(page, {failStatus:true});
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-status')).toContainText('Could not read slideshow status');
  await expect(page.locator('#slideshow-controls')).toBeHidden();
  await openPhoto(page);
  await page.locator('#favorite').click();
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#gallery-tab').click();
  await page.locator('#gallery-filter').selectOption('favorite');
  await expect(star(page, 'saved.png')).toHaveAttribute('aria-pressed', 'true');
  frame.failStatus = false; frame.older = 'tags';
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-status')).toContainText('Update your frame');
  await page.locator('#gallery-tab').click();
  await expect(page.locator('#gallery .star:visible')).toHaveCount(0);
});

test('a failed renewal during a slow write stops the remaining uploads and releases the photo', async ({page}) => {
  await page.clock.install();
  const frame = await tagFrame(page); await openPhoto(page);
  let release;
  frame.holdGallery = () => new Promise(resolve => {release = resolve;});
  frame.holdRenewal = async () => {};
  await page.locator('#save').click();
  await expect.poll(() => Boolean(release)).toBe(true);
  const response = page.waitForResponse(r => r.url().endsWith('/api/lock-image'));
  await page.clock.fastForward(11000);
  await (await response).finished();
  release();
  await expect(page.locator('#activity-detail')).toContainText('Renewal failed');
  expect(frame.calls('/api/lock-image')[1].refresh_only).toBe(true);
  expect(frame.calls('/api/unlock-image')).toHaveLength(1);
  expect(frame.calls('/api/upload-cache')).toHaveLength(0);
  await expect(page.locator('#brightness')).toBeEnabled();
});

test('a disconnected orientation job preserves the local draft', async ({page}) => {
  const frame = await tagFrame(page, {failJob:true}); await openPhoto(page);
  await page.locator('#settings-tab').click();
  await page.locator('#orientation-card summary').click();
  await page.locator('#test-orientation').click();
  await expect(page.locator('#test-activity-title')).toHaveText('Refresh status unavailable');
  // A failed job poll disconnects Android. The website waits for the browser's offline event.
  if (!test.info().project.metadata.android) await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.locator('#choose-tab').click();
  await expect(page.locator('#draft-name')).toHaveText('saved.png');
  expect(frame.calls('/api/lock-image')).toHaveLength(0);
});

test('uncertain tag changes reconcile without replaying writes, even after a concurrent edit', async ({page}) => {
  const frame = await tagFrame(page); await openPhoto(page);
  frame.images[1].tags = ['garden']; frame.refusal = 'Another editor has this photo open';
  await page.locator('#tag-input').fill('family'); await page.locator('#add-tag').click();
  await expect(page.locator('#tag-status')).toContainText('Another device is updating');
  expect(await chips(page)).toEqual(['garden']);
  await expect(page.locator('#tag-input')).toHaveValue('family');
  frame.refusal = null; frame.loseTagResponse = true;
  await page.locator('#favorite').click();
  await expect(page.locator('#tag-status')).toHaveText('Response lost after saving');
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => frame.calls('/api/slideshow').length).toBe(3);
  expect(frame.calls('/api/settings/tags')).toHaveLength(2);
  await page.locator('#gallery-tab').click(); await page.getByRole('button', {name:'beach.png', exact:true}).click();
  await expect(page.locator('#tag-input')).toHaveValue('');
  await expect(page.locator('#tag-status')).toHaveText('');
});

test('polling keeps partial interval input, patches just the changed field and stops away from Settings', async ({page}) => {
  await page.clock.install();
  const frame = await tagFrame(page);
  const reads = () => frame.calls('/api/slideshow').length;
  await page.clock.fastForward(31000); expect(reads()).toBe(1);
  frame.settings.rotation_interval_hours = 23;
  await page.locator('#settings-tab').click();
  const interval = page.locator('#slideshow-interval');
  await expect(interval).toHaveValue('23');
  expect(reads()).toBe(2);
  await interval.selectOption('custom');
  const hours = page.locator('#slideshow-hours');
  await hours.fill('168');
  frame.settings.rotation_enabled = true; frame.settings.rotation_interval_hours = 9;
  await page.clock.fastForward(31000);
  await expect(page.locator('#slideshow-enabled')).toHaveText('Stop slideshow');
  await expect(hours).toHaveValue('168');
  await hours.press('Tab');
  expect(frame.calls('/api/settings/slideshow')).toHaveLength(0);
  await page.getByRole('button', {name:'Set interval'}).click();
  await expect(interval).toHaveValue('168');
  expect(frame.settings.rotation_interval_hours).toBe(168);
  await interval.selectOption('custom');
  for (const value of ['0', '169', '1.5', '']) {
    await hours.fill(value);
    await page.getByRole('button', {name:'Set interval'}).click();
    await expect(hours).toBeVisible();
    expect(await hours.evaluate(input => input.validity.valid)).toBe(false);
  }
  await interval.selectOption('168');
  await expect(hours).toBeHidden();
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_interval_hours:168}]);
  const setActive = active => page.evaluate(visible => {
    if (window.setActive) return window.setActive(visible);
    Object.defineProperty(document, 'hidden', {value: !visible, configurable:true});
  }, active);
  await setActive(false);
  const before = reads();
  await page.clock.fastForward(61000); expect(reads()).toBe(before);
  frame.settings.rotation_interval_hours = 7;
  await setActive(true);
  // The native app rechecks the frame on resume. Wait for its new status
  // before advancing the next poll's clock.
  if (test.info().project.metadata.android) await expect(interval).toHaveValue('7');
  frame.settings.rotation_interval_hours = 6;
  await page.clock.fastForward(31000);
  await expect(interval).toHaveValue('6');
  await page.locator('#gallery-tab').click();
  const after = reads();
  await page.clock.fastForward(31000); expect(reads()).toBe(after);
});

test('a rejected save, a lost response and a status outage all recover without a reconnect', async ({page}) => {
  const frame = await tagFrame(page, {failSave:true});
  await page.locator('#settings-tab').click();
  const enabled = page.locator('#slideshow-enabled'), status = page.locator('#slideshow-status');
  await enabled.click();
  await expect(page.locator('#slideshow-message')).toHaveText('Storage is full');
  await expect(enabled).toHaveText('Start slideshow');
  frame.failSave = false; frame.loseSaveResponse = true;
  await enabled.click(); await expect(status).toContainText('Next photo');
  await expect(page.locator('#slideshow-message')).toHaveText('Could not confirm save');
  frame.failStatus = true; await page.locator('#refresh-slideshow').click();
  await expect(status).toContainText('Could not read slideshow status');
  await expect(page.locator('#slideshow-state')).toBeHidden();
  await expect(page.locator('#slideshow-next')).toBeHidden();
  await expect(enabled).toBeDisabled();
  frame.failStatus = false; await page.locator('#refresh-slideshow').click();
  await expect(enabled).toBeEnabled(); await expect(enabled).toHaveText('Stop slideshow');
  await expect(page.locator('#frame-detail')).toContainText('Connected');
  expect(frame.calls('/api/settings/slideshow')).toHaveLength(2);
});

test('only stopping is available during a tracked display refresh and does not cancel or repeat it', async ({page}) => {
  const frame = await tagFrame(page);
  frame.settings.rotation_enabled = true;
  await openPhoto(page); await page.locator('#send').click();
  await expect(page.locator('#activity-title')).toContainText('Refreshing');
  await page.locator('#settings-tab').click();
  const enabled = page.locator('#slideshow-enabled');
  await expect(enabled).toHaveText('Stop slideshow'); await expect(enabled).toBeEnabled();
  await expect(page.locator('#slideshow-status')).toContainText('even if you stop');
  for (const id of ['slideshow-interval', 'slideshow-all']) await expect(page.locator(`#${id}`)).toBeDisabled();
  await enabled.click();
  await expect(page.locator('#slideshow-state')).toHaveText('Off');
  await expect(page.locator('#slideshow-status')).toContainText('Finishing the current refresh.');
  await expect(enabled).toBeDisabled();
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_enabled:false}]);
  expect(frame.calls('/flash')).toHaveLength(1);
  await page.locator('#choose-tab').click();
  await expect(page.locator('#activity-title')).toContainText('Refreshing');
});

test('a job finishing during a stop request still rebuilds pending photos once', async ({page}) => {
  await page.clock.install();
  const frame = await tagFrame(page);
  frame.settings.rotation_enabled = true;
  await openPhoto(page); await page.locator('#send').click();
  await expect(page.locator('#activity-title')).toContainText('Refreshing');
  await page.locator('#settings-tab').click();
  const enabled = page.locator('#slideshow-enabled');
  await expect(enabled).toHaveText('Stop slideshow');
  let release;
  frame.holdSave = () => new Promise(resolve => {release = resolve;});
  await enabled.click();
  await expect.poll(() => Boolean(release)).toBe(true);
  frame.images[0].needs_processing = true;
  frame.jobStatus = 'Completed';
  const reads = frame.calls('/api/slideshow').length;
  await page.clock.fastForward(2500);
  await expect.poll(() => frame.calls('/api/slideshow').length).toBeGreaterThan(reads);
  expect(frame.calls('/api/upload-dithered')).toHaveLength(1);
  release();
  await expect.poll(() => frame.calls('/api/upload-dithered').length).toBe(2);
  await expect(enabled).toBeEnabled();
  await expect(enabled).toHaveText('Start slideshow');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_enabled:false}]);
  expect(frame.calls('/flash')).toHaveLength(1);
});

test('opening Settings during interval confirmation keeps the confirmed interval', async ({page}) => {
  const frame = await tagFrame(page);
  await page.locator('#settings-tab').click();
  await expect.poll(() => frame.calls('/api/slideshow').length).toBe(2);
  await page.locator('#slideshow-interval').selectOption('custom');
  await page.locator('#slideshow-hours').fill('7');
  let release;
  frame.holdStatus = () => new Promise(resolve => {release = resolve;});
  await page.getByRole('button',{name:'Set interval'}).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.locator('#settings-tab').click();
  release();
  await expect(page.locator('#slideshow-custom')).toBeHidden();
  await expect(page.locator('#slideshow-interval')).toHaveValue('7');
  expect(frame.calls('/api/settings/slideshow')).toEqual([{rotation_interval_hours:7}]);
});

test('a late status from before reconnect cannot replace the new settings', async ({page}) => {
  const frame = await tagFrame(page);
  await page.locator('#settings-tab').click();
  await expect.poll(() => frame.calls('/api/slideshow').length).toBe(2);
  let release;
  frame.holdStatus = () => new Promise(resolve => {release = resolve;});
  await page.locator('#refresh-slideshow').click();
  await expect.poll(() => Boolean(release)).toBe(true);
  frame.settings.rotation_interval_hours = 12;
  await page.locator('#connection > summary').click(); await page.locator('#connect').click();
  await expect(page.locator('#slideshow-interval')).toHaveValue('12');
  const response = page.waitForResponse(r => r.url().endsWith('/api/slideshow'));
  release(); await (await response).finished();
  await expect(page.locator('#slideshow-interval')).toHaveValue('12');
});

for (const outcome of ['success', 'fail']) {
  test(`a late gallery response after reconnect is ignored on ${outcome}`, async ({page}) => {
    const frame = await tagFrame(page);
    let release;
    frame.holdGallery = () => new Promise(resolve => {release = resolve;});
    await page.locator('#gallery-tab').click(); await page.locator('#refresh-gallery').click();
    await expect.poll(() => Boolean(release)).toBe(true);
    frame.images[1].tags.push('favorite');
    await page.locator('#connection > summary').click(); await page.locator('#connect').click();
    await expect(star(page,'saved.png')).toHaveAttribute('aria-pressed','true');
    const response = page.waitForResponse(r => r.url().endsWith('/api/images'));
    release(outcome); await (await response).finished();
    await page.locator('#gallery-filter').selectOption('favorite');
    await expect(page.locator('#gallery .gallery-item:visible')).toHaveCount(2);
    await expect(page.locator('#gallery-status')).toHaveText('');
  });
}

test('a late gallery response cannot undo a confirmed tag change', async ({page}) => {
  const frame = await tagFrame(page); await openPhoto(page);
  let release;
  frame.holdGallery = () => new Promise(resolve => {release = resolve;});
  await page.locator('#gallery-tab').click(); await page.locator('#refresh-gallery').click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.locator('#choose-tab').click(); await page.locator('#favorite').click();
  await expect(page.locator('#favorite')).toHaveAttribute('aria-pressed', 'true');
  const response = page.waitForResponse(r => r.url().endsWith('/api/images'));
  release(); await (await response).finished();
  await page.locator('#gallery-tab').click(); await page.locator('#gallery-filter').selectOption('favorite');
  await expect(page.locator('#gallery .gallery-item:visible')).toHaveCount(2);
  await expect(star(page, 'saved.png')).toHaveAttribute('aria-pressed', 'true');
});

test('persistent local storage failures cannot interrupt a frame save or display', async ({page}) => {
  const frame = await tagFrame(page); await openPhoto(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'drafts' && value.brightness === 25) {
        throw new DOMException('Full', 'QuotaExceededError');
      }
      return put.call(this, value, ...args);
    };
  });
  await page.locator('#brightness').fill('25'); await page.locator('#brightness').dispatchEvent('change');
  await expect(page.locator('#activity-title')).toHaveText('Couldn’t save this draft');
  expect(frame.calls('/api/lock-image')).toHaveLength(0);
  await expect(page.locator('#save')).toBeEnabled();
  await expect(page.locator('#brightness')).toHaveValue('25');
  await page.locator('#save').click();
  await expect(page.locator('#activity-title')).toHaveText('Photo saved.');
  expect(frame.locked).toBe(false);
  expect(frame.calls('/api/upload-dithered')).toHaveLength(1);
  frame.images[1].brightness = 25;
  frame.jobStatus = 'Completed';
  await page.locator('#send').click();
  await expect(page.locator('#activity-title')).toHaveText('Photo displayed.');
  expect(frame.calls('/api/upload-dithered')).toHaveLength(2);
  expect(frame.calls('/flash')).toHaveLength(1);
  expect(frame.locked).toBe(false);
});

test('gallery refresh updates readiness and long tags fit narrow and wide screens', async ({page}) => {
  const frame = await tagFrame(page);
  frame.settings.rotation_enabled = true;
  frame.images[0].needs_processing = true;
  const tag = 'w'.repeat(32);
  frame.images[1].tags = [tag];
  await page.locator('#gallery-tab').click(); await page.locator('#refresh-gallery').click();
  await expect(page.locator('#gallery')).toContainText('Needs processing');
  await expect.poll(() => frame.calls('/api/slideshow').length).toBe(2);
  await openPhoto(page);
  const fits = async width => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  for (const width of [320, 360, 1280]) {
    await page.setViewportSize({width, height:900});
    await page.locator('#choose-tab').click(); await fits(width);
    await page.locator('#gallery-tab').click(); await page.locator('#gallery-filter').selectOption(tag);
    await expect(page.locator('#gallery .gallery-item:visible')).toHaveCount(1);
    await fits(width); await page.locator('#settings-tab').click();
    await expect(page.locator('#slideshow-tags')).toContainText(tag); await fits(width);
  }
  await page.locator('#choose-tab').click();
  await page.locator('#settings-tab').click();
  await expect(page.locator('#slideshow-status')).toContainText('need processing');
  await expect(page.locator('#slideshow-status')).toContainText('0 of 1 favorite ready');
});
