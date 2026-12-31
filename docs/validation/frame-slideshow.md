# Tags and slideshow controls on the Pixel and both frames

## Slideshow controls and local drafts

These Playwright screenshots use test photos. Both screens show the same
frequency and photo source. Only **Start slideshow** enables the schedule.

| Off | On |
| --- | --- |
| <img src="frame-slideshow-off.png" width="310" alt="Six favorites ready with Start slideshow"> | <img src="frame-slideshow-on.png" width="310" alt="Next photo and time with Stop slideshow"> |

The [Edit screen](frame-draft.png) marks adjustments that haven't reached
the frame. Tags save immediately. If another device changes the original
or its adjustments, the app keeps the draft and offers a separate copy.

![A photo conflict with a Save a copy button](frame-photo-conflict.png)

On December 29, 2026, the [signed branch build](https://github.com/aortez/inky-soup/actions/runs/52648746142)
at `ad510d7` restored the Pixel's draft and adjustments after an in-place
update. With that draft open, the large frame reported an active hourly
slideshow with seven favorites ready. The small frame's schedule stayed off.
The server update preserved the photo files, tags, settings and next scheduled
change on both frames. No display job was submitted for this check.

The follow-up changes were tested locally. With a disposable Rocket server,
two clients shared one photo. The first client lost a rotation reply and
then a cache upload reply in separate saves. In each case it could retry
after the other client rebuilt the photo. It could also change brightness
again after the lost upload reply. A subsequent edit by the other client
triggered a conflict and its brightness setting survived.

Older clients can still pause a slideshow by keeping a photo open. The earlier
checks below describe the controls and behavior of the build under test then.

## Earlier Pixel checks with simulated refreshes

On December 28, 2026, the shared Frame app passed the
[#33](https://github.com/aortez/inky-soup/issues/33) checks below. The Pixel
used the native Android transport over Wi-Fi. Both Pis ran the candidate Rust
server in parallel with the installed service. The display command checked that
the job snapshot existed, logged its path and orientation, and slept for eight
seconds. No e-ink panel was driven during these checks.

![Pixel editor with a starred photo, filtered gallery and slideshow settings](frame-slideshow.png)

The screenshots show a disposable test photo on the small frame. The editor
and Settings came from the debug WebView. The gallery came from Android screen
capture after a WebView screenshot timed out. The check continued with the
same saved draft and test server.

### Equipment and isolation

| Frame | Panel and mounting | Live library | Automatic job observed after the tag command returned |
| --- | --- | ---: | ---: |
| Pi Zero 2 W | 5.7-inch, 600 × 448, 0°, revision 0 | 4 photos | 960 ms |
| Pi Zero W | 13.3-inch 2025, 1600 × 1200, 180°, revision 5 | 16 photos | 425 ms |

- The Pixel 9 Pro XL ran Android 17 with Android System WebView 159.0.8154.80.
  The debug build used the existing 0.2.3 version label and a temporary Gradle
  debug application ID suffix `.acceptance`. Its APK SHA-256 was
  `226e21947a26cf52631405aad001ed8aed502b84bf82897eb71659a002a66a82`.
- The ARMv6/VFPv2 server was built with Rust 1.85.0, Zig 0.14.1,
  `arm-unknown-linux-gnueabihf` and `target-cpu=arm1176jzf-s`. Both copies had
  SHA-256 `fc1d0385c2440b1d2dff49d8d584682fa2316bb0ed4479e005302bd873efbe4e`.
- The installed servers on port 8000 still use the earlier favorites API.
  The test app loaded all thumbnails, hid tag and schedule controls and showed
  the software update message. Both live galleries had zero photos awaiting
  processing before connecting.
- Each candidate listened on port 18081 with private temporary directories for
  `INKY_SOUP_DATA_DIR` and `INKY_SOUP_IMAGES_DIR`. Each had its own device ID,
  settings and empty gallery. The large frame's mount configuration was copied
  into its test settings. Rescue was disabled with `INKY_SOUP_RESCUE=0` and
  `INKY_SOUP_DISPLAY_COMMAND` pointed at the test script.

### Checks on each Pi

1. Save a color-bar PNG from the phone. Verify one ready photo, star it, add
   two tags and remove one. Set brightness to 25 without saving again.
2. Enable a six-hour slideshow while editing. Select `garden`, switch to
   **Every photo**, then switch back. Verify the selection survives, one
   photo is ready and the edit lock pauses the schedule.
3. Choose **Finish editing**. Verify the pause clears. Force-stop and relaunch
   the test app. The draft still reads 25, the server still reads 0, and
   the app has left the lock free.
4. Filter by `garden` and unstar the photo. Acquire the photo lock in another
   session, tap its gallery star and verify HTTP 409, the refusal message and
   unchanged tags. Release the other session's lock and star the photo again.
5. Resume editing and display the photo. While the job is flashing, turn off
   the schedule. The server received exactly one `POST /flash`, the job
   completed with the correct rotation, and the saved brightness was 25.
6. In a separate scheduler run, start with a prepared photo and an overdue
   schedule selecting an unused tag. Wait for the empty scan. Confirm
   `no_matching_photos` and an idle queue, then apply the tag with
   `inky-cli tag`. The table records elapsed time to observe an automatic
   job in the queue or in progress, measured from the CLI's return. Both
   jobs finished and advanced the cursor after stopping the schedule.

On the large frame, a CLI change while the interval field was being edited
appeared in Settings after 29.7 seconds. The phone kept the typed 168 hours
and saved that field without reverting the remotely enabled slideshow.

The test APK and temporary servers and data were removed. The signed
[0.2.3 APK](android-release-0.2.3.md) retained its published SHA-256. Both
live services remained active with their original gallery counts, mount
settings, idle queues and disabled slideshows.

## Physical slideshow refreshes

On December 28, we tested both frames over Wi-Fi, first in Chromium
and then on the Pixel 9 Pro XL. Both clients used the same ARM
server build on both Pis. The Pixel ran the Android build from
[`fe47641`](https://github.com/aortez/inky-soup/commit/fe4764155c01e0a2bf6e16c0ed79657a1d97949d)
under the separate `.acceptance` package. The installed test APK had SHA-256
`1154bc8c5a0f1d3778a3b727a8a34be43bec49f1e5bf5de9ce160427e4b7487d`.

Each run used a fresh temporary gallery with a single unstarred color card
uploaded with `inky-cli upload --prepared`. The display command checked the
card's SHA-256 and mounting rotation and allowed one invocation of the
installed display driver per run.

With each temporary server stopped, we set its private schedule to an
overdue interval and selected `favorite`. After restarting, we confirmed
`no_matching_photos` and an idle queue, then starred the card in the gallery.
The first timing measures when the test observed the automatic job after
the app showed the star. The second measures the display job itself.

| Client | Panel | Job observed after star | Display duration | Rotation |
| --- | --- | ---: | ---: | ---: |
| Chromium | 5.7-inch | 459 ms | 38.1 s | 0° |
| Chromium | 13.3-inch | 964 ms | 43.6 s | 180° |
| Pixel | 5.7-inch | 809 ms | 36.5 s | 0° |
| Pixel | 13.3-inch | 838 ms | 42.6 s | 180° |

On each frame, Settings showed the busy display. We turned off the schedule
and confirmed the job was still flashing. Each server completed one
`automatic` job per run, recorded the card as its last rotated photo and kept
the schedule off. Neither client issued a manual `POST /flash`.

The Pixel also passed two checks after the physical refreshes.

- On the large frame, the CLI changed the interval from 24 to 12 hours
  and enabled the schedule while the phone showed an unsaved 168. A poll
  picked up the change after 29.6 seconds and kept the typed value.
  Returning the field to 24 and leaving it showed the frame's current
  12 hours. The phone then stopped the schedule.
- On the small frame, the phone added a custom tag and adjusted brightness
  to 25. After Finish editing and a forced app restart, the draft still
  showed 25 and stayed read-only until Resume editing. Removing the tag
  left the frame's saved brightness unchanged.

### Visual check and restoration

For a separate visual check, we used `inky-cli tag` to add `favorite` to
the same test cards. Both frames refreshed automatically. We stopped the
temporary servers and left the cards on screen until the owner confirmed
they looked correct. Each card showed SLIDESHOW, color bars, TOP and BOTTOM
labels and the frame size (SMALL or LARGE).

After each run, we restored the original displays with
`inky-cli rescue restore --wait` against each installed service.
All restore jobs completed. SHA-256 checks of the live image, settings and
recovery files matched the pre-test values on both devices. Both queues
were idle and all 20 original photos were ready.
We removed the temporary APK and verified the original signed APK's hash.
A signed rollout and an internet outage remain separate checks.

## Automated checks

Run from the checkout root with the [app prerequisites](../../app/README.md#build-and-install).

```sh
cargo +1.85.0 test --locked --manifest-path upload-server/Cargo.toml
cargo +1.94.1 test --locked --manifest-path cli/Cargo.toml
(cd upload-server && npm run lint && npm test)
cd app
npm run test:unit
npm test
npm run test:pwa
npm run test:android:web
npm run build:android
cd android
./gradlew --no-daemon :app:testDebugUnitTest :app:lintDebug
```

The server passed 39 Rust tests and 136 legacy JavaScript tests. The CLI
passed 27, app units 79, web 73, PWA 8, Android browser 66 and Android
Java 19. Android lint reported zero errors and eight warnings in unchanged
files. The shared [slideshow suite](../../app/tests/frame-slideshow.spec.js)
also covers delayed responses, failed draft storage, lost replies, status
outages, old firmware, foreground polling and gallery regeneration if a job
finishes during a request to stop the schedule.

Vite intermittently logged worker script load errors during the full web
suite. Three traced reruns of the rotation and reload test fetched both
worker dependencies with HTTP 200. The slideshow suite passed three
consecutive runs without those messages.
