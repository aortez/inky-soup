# Tags and slideshow controls on the Pixel and both frames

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

## Equipment and isolation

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

## Checks on each Pi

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
settings, idle queues and disabled slideshows. A signed rollout, an internet
outage and physical slideshow refreshes remain separate checks.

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
passed 27, app units 79, web 67, PWA 8, Android browser 60 and Android
Java 19. Android lint reported zero errors and eight warnings in unchanged
files. The shared [slideshow suite](../../app/tests/frame-slideshow.spec.js)
also covers delayed responses, failed draft storage, lost replies, status
outages, old firmware and foreground polling.

Vite intermittently logged worker script load errors during the full web
suite. Three traced reruns of the rotation and reload test fetched both
worker dependencies with HTTP 200. The slideshow suite passed three
consecutive runs without those messages.
