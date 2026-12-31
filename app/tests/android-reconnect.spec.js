import {test, expect} from '@playwright/test';

async function bridge(page, scenario = {}) {
  await page.addInitScript(scenario => {
    const small = {id:'a'.repeat(32),instance_id:'c'.repeat(32),name:'Kitchen',api_version:1,capabilities:['device-identity-v1'],base:'http://192.168.1.2:8000'};
    const large = {...small,id:'b'.repeat(32),name:'Kitchen',base:'http://192.168.1.3:8000'};
    const config = model => model === 'small' ? {model:'impression-5.7',width:600,height:448,thumb_width:150,thumb_height:112,physical_width:600,physical_height:448,rotation_revision:0} : {model:'impression-13.3-2025',width:1600,height:1200,thumb_width:400,thumb_height:300,physical_width:1600,physical_height:1200,rotation_revision:0};
    small.config=config('small'); large.config=config('large');
    if (!localStorage.getItem('initialized')) {
      localStorage.setItem('initialized','1');
      localStorage.setItem('sparkle-frames-v1',JSON.stringify({version:1,selected:small.id,frames:[small,large]}));
      if (scenario.job) localStorage.setItem('sparkle-job',JSON.stringify({id:7,deviceId:small.id,instanceId:small.instance_id,base:small.base,filename:'photo.jpg',createdAt:123}));
    }
    window.services=[{base:'http://192.168.1.9:8000'},{base:large.base}];
    window.apiCalls=[]; window.discoveries=0; window.scenario={...scenario,...JSON.parse(localStorage.getItem('test-network') || '{}')};
    let counter=0;const files=new Map(),listeners={};
    window.resumeFrame=()=>listeners.appStateChange?.({isActive:true});
    window.pauseFrame=()=>listeners.appStateChange?.({isActive:false});
    window.Capacitor={PluginHeaders:['FrameTransport','FrameDiscovery','FrameBle','App'].map(name=>({name,methods:[
      ...['select','request','read','release','create','append','discover','removeListener'].map(name=>({name,rtype:'promise'})),{name:'addListener',rtype:'callback'},
    ]})), nativeCallback(plugin,method,args,callback){listeners[args.eventName]=callback;return `${plugin}-${args.eventName}`;},
    async nativePromise(plugin,method,args){
      if(plugin==='FrameDiscovery'&&method==='discover'){
        window.discoveries++;
        if(window.scenario.denied)throw Error('Allow local-network access in Android Settings, then retry discovery.');
        return {services:window.scenario.missing?[]:window.services};
      }
      if(plugin!=='FrameTransport')return {};
      if(method==='select')return {};
      if(method==='append'){files.set(args.id,(files.get(args.id)||'')+atob(args.data));return {};}
      if(method==='create')return {id:String(++counter)};
      if(method==='release'){files.delete(args.id);return {};}
      if(method==='read')return {data:btoa(files.get(args.id).slice(args.offset))};
      if(method==='request'){
        window.apiCalls.push({base:args.base,path:args.path,method:args.method});
        if(args.path==='/api/device'&&window.scenario.holdIdentity){
          window.scenario.holdIdentity=false;
          await new Promise(resolve=>{window.finishIdentity=resolve;});
        }
        if(window.scenario.missing)throw Error('Cannot reach frame');
        if(args.path.startsWith('/api/flash/status/')) window.reconciledJob=true;
        if(args.path==='/api/images'&&window.reconciledJob&&window.scenario.holdCompletionGallery) {
          window.scenario.holdCompletionGallery=false;
          await new Promise(resolve=>{window.finishGallery=resolve;});
        }
        const moved=window.scenario.moved;
        let identity=args.base.endsWith('1.9:8000')?small:args.base===small.base?(moved?large:small):large;
        identity={...identity,base:args.base};
        if(window.scenario.restarted&&identity.id===small.id)identity.instance_id='d'.repeat(32);
        let data=args.path==='/api/lock-image'?{locked:true}:args.path==='/api/device'?identity:args.path==='/api/display-config'?identity.config:args.path.startsWith('/api/flash/status/')?{filename:'photo.jpg',created_at:123,status:window.scenario.jobStatus || 'Completed'}:[];
        if(args.path==='/upload')data={filename:/filename="([^"]+)"/.exec(files.get(args.bodyId))[1]};
        const text=JSON.stringify(data),id=String(++counter);files.set(id,text);
        return {id,size:text.length,status:200,contentType:'application/json'};
      }
      return {};
    }};
  },scenario);
}

test('reused IP discovers saved identity, persists new address, and reconnects after restart',async({page})=>{
  await bridge(page,{moved:true});await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  expect(await page.locator('#address').inputValue()).toBe('http://192.168.1.9:8000');
  const calls=await page.evaluate(()=>window.apiCalls);
  expect(calls.filter(call=>call.base==='http://192.168.1.2:8000').every(call=>call.path==='/api/device')).toBe(true);
  await page.reload();await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  expect(await page.evaluate(()=>window.discoveries)).toBe(0);
});
test('two same-name frames remain distinct, selected model persists, forget never deletes photos',async({page})=>{
  await bridge(page);await page.goto('/');await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.locator('#connection > summary').click();
  await expect(page.locator('#frame-picker option')).toHaveText(['Choose a frame','Kitchen · 5.7″','Kitchen · 13.3″']);
  await page.locator('#frame-picker').selectOption('b'.repeat(32));
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  await page.reload();await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  await page.locator('#connection > summary').click();
  await expect(page.locator('#frame-picker option')).toHaveText(['Choose a frame','Kitchen · 5.7″','Kitchen · 13.3″']);
  await page.locator('#forget').click();
  await expect(page.locator('#frame-name')).toHaveText('Connect a frame');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-frames-v1')).frames.map(frame=>frame.id))).toEqual(['a'.repeat(32)]);
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
  await page.reload();await expect(page.locator('#frame-name')).toHaveText('Connect a frame');
});
test('WiFi and Bluetooth have distinct fills and share a disabled state during discovery', async ({page}) => {
  await bridge(page);
  await page.goto('/');
  const card = page.locator('#connection');
  await expect(card).toHaveClass(/connected/);
  await page.locator('#connection > summary').click();
  const wifi = page.getByRole('button', {name:'Find frames on WiFi'});
  const bluetooth = page.getByRole('button', {name:'Add frame over Bluetooth'});
  const fill = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
  await expect(bluetooth).toBeEnabled();
  const primary = await fill(wifi);
  const secondary = await fill(bluetooth);
  expect(secondary).not.toBe(primary);
  expect(secondary).not.toBe(await fill(card));
  expect(secondary).not.toBe('rgba(0, 0, 0, 0)');

  await page.evaluate(() => {window.scenario.holdIdentity = true;});
  await wifi.click();
  await page.waitForFunction(() => typeof window.finishIdentity === 'function');
  await expect(wifi).toBeDisabled();
  await expect(bluetooth).toBeDisabled();
  const disabled = await fill(wifi);
  expect([primary, secondary]).not.toContain(disabled);
  await expect(bluetooth).toHaveCSS('background-color', disabled);

  await page.evaluate(() => window.finishIdentity());
  await expect(wifi).toHaveCSS('background-color', primary);
  await expect(bluetooth).toHaveCSS('background-color', secondary);
  await bluetooth.click();
  await expect(page.locator('#setup-dialog')).toBeVisible();
});

test('resume discovers an address change without setup',async({page})=>{
  await bridge(page);await page.goto('/');await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(()=>{window.scenario.moved=true;window.resumeFrame();});
  await expect(page.locator('#address')).toHaveValue('http://192.168.1.9:8000');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await expect(page.locator('#setup-dialog')).not.toBeVisible();
});
for(const beforeResume of [false,true])for(const moved of [false,true])test(`picker result waits for frame verification; beforeResume=${beforeResume}, moved=${moved}`,async({page})=>{
  await bridge(page);await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#f00';ctx.fillRect(0,0,16,16);
    return canvas.toDataURL().split(',')[1];
  });
  const file={name:'picker.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
  await page.evaluate(()=>{window.apiCalls=[];window.scenario.holdIdentity=true;});
  if(beforeResume){
    await page.evaluate(()=>window.pauseFrame());
    await page.locator('#import-photos').setInputFiles(file);
  }
  await page.evaluate(()=>{window.resumeFrame();});
  await expect.poll(()=>page.evaluate(()=>typeof window.finishIdentity)).toBe('function');
  if(!beforeResume)await page.locator('#import-photos').setInputFiles(file);
  expect(await page.evaluate(()=>window.apiCalls.filter(call=>call.method==='POST'))).toHaveLength(0);
  await page.evaluate(moved=>{window.scenario.moved=moved;window.finishIdentity();},moved);
  await expect(page.locator('#import-summary')).toHaveText('1 of 1 saved. Photos are saved without refreshing the display.');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  const calls=await page.evaluate(()=>window.apiCalls.filter(call=>call.method==='POST'));
  expect(calls.every(call=>call.base===`http://192.168.1.${moved?9:2}:8000`)).toBe(true);
  const writes=calls.map(call=>call.path);
  expect(writes.filter(path=>path==='/upload')).toHaveLength(1);
  expect(writes).toContain('/api/upload-dithered');
  expect(writes).not.toContain('/flash');
});
test('a picker result reports a failed reconnect without uploading to an unverified frame',async({page})=>{
  await bridge(page);await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(()=>{window.apiCalls=[];window.scenario.holdIdentity=true;window.resumeFrame();});
  await expect.poll(()=>page.evaluate(()=>typeof window.finishIdentity)).toBe('function');
  await page.locator('#import-photos').setInputFiles({name:'picker.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')});
  await page.evaluate(()=>{window.scenario.missing=true;window.finishIdentity();});
  await expect(page.locator('#activity-title')).toHaveText('Could not add the selected photos');
  await expect(page.locator('#activity-detail')).toHaveText('Reconnect to your frame, then choose the photos again.');
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
});
for(const restarted of [false,true])test(`remembered job is reconciled without resubmission; restarted=${restarted}`,async({page})=>{
  await bridge(page,{moved:true,job:true,restarted});await page.goto('/');
  await expect(page.locator('#activity-title')).toHaveText(restarted?'Previous refresh status unavailable':'Photo displayed.');
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
  expect(await page.evaluate(()=>localStorage.getItem('sparkle-job'))).toBeNull();
  if(restarted) expect(await page.evaluate(()=>window.apiCalls.some(call=>call.path.includes('/flash/status/')))).toBe(false);
});
for(const denied of [false,true])test(`unavailable/discovery denied exposes recovery; denied=${denied}`,async({page})=>{
  await bridge(page,{missing:true,denied});await page.goto('/');
  await expect(page.locator('#connection-status')).toContainText(denied?'Allow local-network access':'saved frame is unavailable');
  await expect(page.locator('#frame-recovery')).toBeVisible();await expect(page.locator('#add-frame')).toBeEnabled();
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-frames-v1')).selected)).toBe('a'.repeat(32));
});

test('a frame that changes identity during handshake is never remembered or written to',async({page})=>{
  await bridge(page);
  await page.addInitScript(()=>{
    const original=window.Capacitor.nativePromise;
    let reads=0;
    window.Capacitor.nativePromise=async(plugin,method,args)=>{
      if(plugin==='FrameTransport'&&method==='request'&&args.path==='/api/device'&&++reads===2)window.scenario.moved=true;
      return original(plugin,method,args);
    };
  });
  await page.goto('/');await expect(page.locator('#connection-status')).toContainText('frame changed while connecting');
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-frames-v1')).selected)).toBe('a'.repeat(32));
});


test('resume rebinds a saved draft at its verified new address without taking a lease',async({page})=>{
  await bridge(page);await page.goto('/');await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=10;canvas.height=10;
    const blob=await new Promise(resolve=>canvas.toBlob(resolve));
    const db=await new Promise((resolve,reject)=>{const open=indexedDB.open('sparkle-frame',1);open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts','readwrite');tx.objectStore('drafts').put({blob,name:'photo.jpg',sourceFilename:'photo.jpg',sourceDeviceId:'a'.repeat(32),sourceFrame:'http://192.168.1.2:8000'},'current');
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
  });
  await page.reload();await expect(page.locator('#save')).toBeEnabled();
  await page.evaluate(()=>{window.apiCalls=[];window.scenario.moved=true;window.resumeFrame();});
  await expect(page.locator('#address')).toHaveValue('http://192.168.1.9:8000');
  await expect(page.locator('#save')).toBeEnabled();
  await expect(page.locator('#fit')).toBeEnabled();
  const writes=await page.evaluate(()=>window.apiCalls.filter(call=>call.method==='POST'));
  expect(writes).toHaveLength(0);
  await expect(page.locator('#delete')).toBeVisible();
});

test('switching frames after an unavailable startup preserves the other frame job',async({page})=>{
  await bridge(page,{missing:true,job:true});await page.goto('/');
  await expect(page.locator('#connection-status')).toContainText('saved frame is unavailable');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-job')).id)).toBe(7);
  await page.evaluate(()=>{window.scenario.missing=false;localStorage.setItem('test-network',JSON.stringify({missing:false}));});
  await page.locator('#frame-picker').selectOption('b'.repeat(32));
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  expect(await page.evaluate(()=>window.apiCalls.filter(call=>call.path.includes('/api/flash/status/')))).toHaveLength(0);
  await page.reload();
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  await page.locator('#connection > summary').click();
  await page.locator('#frame-picker').selectOption('a'.repeat(32));
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await expect(page.locator('#activity-title')).toHaveText('Photo displayed.');
  expect(await page.evaluate(()=>window.apiCalls.filter(call=>call.path.includes('/api/flash/status/')).map(call=>call.base))).toEqual(['http://192.168.1.2:8000']);
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
});

for (const jobStatus of ['Completed', 'Failed']) test(`remembered ${jobStatus} job restores the draft without claiming the photo`,async({page})=>{
  await bridge(page,{jobStatus});await page.goto('/');await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=10;canvas.height=10;
    const blob=await new Promise(resolve=>canvas.toBlob(resolve));
    const db=await new Promise((resolve,reject)=>{const open=indexedDB.open('sparkle-frame',1);open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts','readwrite');tx.objectStore('drafts').put({blob,name:'photo.jpg',sourceFilename:'photo.jpg',sourceDeviceId:'a'.repeat(32),sourceFrame:'http://192.168.1.2:8000'},'current');
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
    localStorage.setItem('sparkle-job',JSON.stringify({id:7,deviceId:'a'.repeat(32),instanceId:'c'.repeat(32),base:'http://192.168.1.2:8000',filename:'photo.jpg',createdAt:123}));
  });
  await page.reload();
  await expect(page.locator('#activity-title')).toHaveText(jobStatus === 'Completed' ? 'Photo displayed.' : 'The display could not refresh.');
  await expect(page.locator('#preview-status')).toContainText('Ready.');
  await expect(page.locator('#fit')).toBeEnabled();
  await expect(page.locator('#save')).toBeEnabled();
  expect(await page.evaluate(()=>window.apiCalls.filter(call=>call.path==='/api/lock-image'))).toHaveLength(0);
});


test('frame selection stays blocked until completed job cleanup finishes',async({page})=>{
  await bridge(page,{job:true,holdCompletionGallery:true});await page.goto('/');
  await expect(page.locator('#activity-title')).toHaveText('Photo displayed.');
  await expect.poll(()=>page.evaluate(()=>typeof window.finishGallery)).toBe('function');
  await expect(page.locator('#frame-picker')).toBeDisabled();
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-job')).id)).toBe(7);
  await page.evaluate(()=>window.finishGallery());
  await expect(page.locator('#frame-picker')).toBeEnabled();
  expect(await page.evaluate(()=>localStorage.getItem('sparkle-job'))).toBeNull();
});


test('a typed address adds another frame without discovery or forgetting the selected frame',async({page})=>{
  await bridge(page);
  await page.addInitScript(()=>{
    if(localStorage.getItem('single-frame-seeded'))return;
    localStorage.setItem('single-frame-seeded','1');
    const saved=JSON.parse(localStorage.getItem('sparkle-frames-v1'));
    saved.frames=saved.frames.filter(frame=>frame.id==='a'.repeat(32));
    localStorage.setItem('sparkle-frames-v1',JSON.stringify(saved));
  });
  await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(()=>{window.scenario.denied=true;window.apiCalls=[];});
  await page.locator('#connection > summary').click();
  await page.locator('#manual-address summary').click();
  await page.locator('#address').fill('192.168.1.3');
  await page.locator('#connect').click();
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  expect(await page.evaluate(()=>window.discoveries)).toBe(0);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-frames-v1')).frames.map(frame=>frame.id).sort())).toEqual(['a'.repeat(32),'b'.repeat(32)]);
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.base==='http://192.168.1.3:8000'&&call.method==='GET'))).toBe(true);
  await page.reload();await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
});

test('corrupt saved settings offer recovery and allow a verified manual connection',async({page},testInfo)=>{
  await bridge(page);
  await page.addInitScript(()=>localStorage.setItem('sparkle-frames-v1','{'));
  await page.goto('/');
  await expect(page.locator('#connection-status')).toContainText('Saved frame settings could not be read');
  await page.screenshot({path:testInfo.outputPath('registry-recovery.png'),fullPage:true});
  await page.locator('#manual-address summary').click();
  await page.locator('#address').fill('192.168.1.2');
  await page.locator('#connect').click();
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-frames-v1')).selected)).toBe('a'.repeat(32));
});

test('picker persistence failure releases controls and can be retried',async({page})=>{
  await bridge(page);await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key==='sparkle-frames-v1'&&window.failSelection)throw Error('Storage is full.');
      return original.call(this,key,value);
    };window.failSelection=true;
  });
  await page.locator('#connection > summary').click();
  await page.locator('#frame-picker').selectOption('b'.repeat(32));
  await expect(page.locator('#connection-status')).toContainText('Storage is full');
  await expect(page.locator('#frame-picker')).toBeEnabled();
  await expect(page.locator('#connect')).toBeEnabled();
  await expect(page.locator('#frame-picker')).toHaveValue('a'.repeat(32));
  await page.evaluate(()=>{window.failSelection=false;});
  await page.locator('#frame-picker').selectOption('b'.repeat(32));
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
});

test('failed automatic reconnect exposes status retry and preserves the active job',async({page})=>{
  await bridge(page,{job:true,jobStatus:'Processing'});await page.goto('/');
  await expect(page.locator('#activity-title')).toHaveText('Refreshing your frame…');
  await page.evaluate(()=>{window.scenario.missing=true;window.resumeFrame();});
  await expect(page.locator('#connection-status')).toContainText('saved frame is unavailable');
  await expect(page.locator('#activity-title')).toHaveText('Refresh status unavailable');
  await expect(page.locator('#retry-status')).toBeVisible();
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('sparkle-job')).id)).toBe(7);
  await page.evaluate(()=>{window.scenario.missing=false;window.scenario.jobStatus='Completed';});
  await page.locator('#retry-status').click();
  await expect(page.locator('#activity-title')).toHaveText('Photo displayed.');
  expect(await page.evaluate(()=>window.apiCalls.every(call=>call.method==='GET'))).toBe(true);
});


test('committed selection survives stale WebView storage after process termination',async({page})=>{
  await bridge(page);await page.goto('/');
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 5.7″');
  const stale = await page.evaluate(()=>localStorage.getItem('sparkle-frames-v1'));
  await page.locator('#connection > summary').click();
  await page.locator('#frame-picker').selectOption('b'.repeat(32));
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  await expect(page.locator('#frame-picker')).toBeEnabled();
  // Android can restore an older localStorage snapshot after force-stop.
  await page.evaluate(value=>localStorage.setItem('sparkle-frames-v1',value),stale);
  await page.reload();
  await expect(page.locator('#frame-detail')).toHaveText('Connected frame · 13.3″');
  await page.locator('#connection > summary').click();await page.locator('#forget').click();
  await expect(page.locator('#frame-name')).toHaveText('Connect a frame');
  await page.evaluate(value=>localStorage.setItem('sparkle-frames-v1',value),stale);
  await page.reload();await expect(page.locator('#frame-name')).toHaveText('Connect a frame');
  expect(await page.evaluate(()=>window.apiCalls)).toEqual([]);
});
