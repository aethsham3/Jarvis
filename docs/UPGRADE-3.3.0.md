# JARVIS 3.3.0 — Complete AI Assistant Upgrade (2026-12-23)

Upgrade of the existing 3.2.0 project. Existing functionality, architecture
(React HUD / TypeScript brain / Rust core / Tauri shell / Kotlin plugin), the
one dispatch chokepoint and the one native bridge are preserved. Nothing was
rewritten from scratch and no existing feature was removed.

**Honest status:** this release is code-complete and unit-tested where this
build machine allows (see Testing). It has **not yet been proven on a real
phone or PC**. Do not call the voice loop "complete" until the device checks
in `docs/TESTS-NEEDED.md` §3.3.0 pass on the owner's phone.

## New features

### Voice (Module 1)
- ElevenLabs TTS engine (`src/brain/platform/elevenTts.ts`): Brian voice
  `nPczCjzI2devNBz1zQrb` by default, `eleven_multilingual_v2` model
  (Hindi / English / Urdu / Roman Hinglish), sentence-chunked streaming,
  instant cancel on STOP / barge-in (audio + fetch both stop).
- Voice modes picker in Settings: Continuous Conversation, Push-to-Talk,
  Text-Only, Voice Disabled. States tracked: Listening, Thinking, Speaking,
  Interrupted, Idle.
- Continuous mode: after a spoken reply the mic reopens automatically.
- Barge-in echo guard: sustained-level check so JARVIS's own loudspeaker
  output does not false-interrupt; on interrupt speech stops immediately.
- Fallback: no key, exhausted credits or network failure → Android phone
  voice speaks instead; a reply never silently dies.

### Memory (Module 2)
- Categories: Preferences / Projects / People / Commands / Facts, with filter
  chips, counts and per-row badges; user-chosen category overrides persist.
- Edit any fact inline (timestamp preserved, duplicates rejected, old text
  tombstoned so PC sync cannot resurrect it); clear-by-category with
  two-tap confirm; search across facts and saved conversation bodies.
- Temporary vs long-term: temporary facts live only in the session, are not
  persisted and not synced to PC. Sensitive facts (password/OTP/bank/card/
  health/salary) are never auto-saved by the nightly digest — only explicit
  "remember…" or typing in the Memory view saves them.
- Preference learning never auto-changes settings, permissions or approvals.

### Devices (Module 3)
- Wi-Fi / Bluetooth: Android 10+ forbids apps toggling these, so
  `wifi_settings` / `bluetooth_settings` open the system panel and say the
  toggle is yours to tap. JARVIS never claims it switched them.
- Clipboard phone → PC (`devices clipboard_to_pc`) after your approval.
  PC → phone clipboard is **not** implemented (the Windows companion has no
  clipboard-read tool yet) and is not faked.
- Device status dashboard in Settings ▸ Devices: this phone, PC
  connected/presence/capabilities, TV status route.

### Proactive (Module 4)
- Calendar modify: editing an agenda item updates the mirrored calendar
  event (title + time); missing permission fails plainly.
- Routine pause/resume: a paused routine does not run by any scheduled
  route (timed, home, background); manual run by name still works.
- Scheduled run history: real outcomes only (never assumed success), capped
  at 50 records, failure notes say whether the once-a-day retry was handed
  back; last 5 runs shown in the widget.
- `upcoming` summary: next 7 days of dated agenda items, only when asked —
  no unsolicited pushes.

### Research & documents (Module 5)
- DOCX / XLSX parsing on-device, no new dependency, nothing uploaded:
  paragraphs/tables/footnotes; every sheet as tabbed rows. 10 MB cap,
  inflated-XML caps, macros/images/embedded objects never read or run.
  Works for attachments and for granted-folder `read_file`. Old `.doc`/`.xls`
  are not supported; XLSX date cells show stored numbers, no formatting.
- Deep research structured report: sub-questions, findings per sub-question,
  comparison table when comparing, where sources disagree, what stayed
  unverified, and a Sources list of only URLs actually read. Inventing
  sources/titles/dates is explicitly forbidden in the agent brief.
- Document Q&A names the file (and sheet); if the answer is not in the file
  it says so instead of guessing. Coding review uses structure + files read;
  never overwrites/deletes project files without explicit approval.

### Agents & automation (Module 7)
- Named agents on the same dispatcher: Main (was Auto), Research, Coding,
  Device Control, Memory, Automation, plus existing Phone/Files/Scheduler/
  Content/Desktop/Browser. `@coding`, `@device`, `@memory`, `@automation`,
  `@main` and spoken "tell the memory agent to…" all route correctly.
- Task dashboard summary from real journal records: running (with agent
  names), completed, failed/cancelled, pending approval, steps done/failed.
  No fake progress.
- Safety rules in every brief: no overwrite/delete/destructive command
  without explicit approval; purchases/payments/account changes/submits stop
  at an approval checkpoint; a step that may already have happened is never
  blindly repeated.

## Setup

1. Build on a machine with Rust (`cargo` + `wasm32-unknown-unknown` target),
   Node, Android SDK/NDK and your signing key:
   `cd jarvis-studio-gui && npm install && npm run android:build`
   (debug: `npm run android:build:debug`).
2. Install the APK on the phone.
3. Add your AI provider key(s) as before (Gemini/Groq/etc.) in
   Settings ▸ API keys. STT needs Groq Whisper or Vertex.
4. ElevenLabs: see API configuration below.
5. Grant permissions as features are enabled (below), then run the device
   checks in `docs/TESTS-NEEDED.md` §3.3.0.

## API configuration (ElevenLabs)

- The API key is entered **by the owner in the app**: Settings ▸ API keys ▸
  ElevenLabs. It is stored in the Android Keystore (`elevenlabsKey` via
  `SecureSecretStore.kt`), fetched at call time, and never hardcoded, never
  in the frontend bundle, never logged. Never send the key in chat.
- Voice ID, stability, similarity and style are configurable in Settings ▸
  Voice. Default voice ID is Brian `nPczCjzI2devNBz1zQrb`.
- Free tier is roughly 10,000 characters/month. When credits run out,
  JARVIS falls back to the Android phone voice automatically.

## Permissions

Microphone (voice), accessibility (app control), notification access
(notification reading/reply), exact alarms (reminders/routines), overlay
(STOP button), calendar read/write (calendar sync + edit-mirror), contacts
(calling/messaging), assistant role (assist sheet). Sideloaded builds may
need Android's "restricted settings" step. TV control needs network ADB
pairing; PC control needs the separate Windows companion paired by QR.

## Architecture changes

- New modules: `brain/platform/elevenTts.ts`, `brain/memory/categories.ts`,
  `brain/documents.ts`, `brain/schedule/proactive.test.ts` coverage, named
  agent routes in `brain/agents.ts` + Rust `core/src/language/agents.rs`.
- New secret field `elevenlabsKey` in the existing Keystore allowlist.
- Routine `paused` state in Rust core + TS; agenda edit returns the edited
  row for calendar mirroring; Kotlin `calendar_action update`,
  `wifi_settings`/`bluetooth_settings` direct actions, DOCX/XLSX folder
  reading in `FileText.kt`.
- Contract pin refreshed: `contracts/devices-v1/manifest.json` golden.json
  SHA-256 updated to match the shipped fixture (the pin was stale and
  `test:contracts` failed before this fix; all 52 fixtures pass now).
- Version 3.2.0 → 3.3.0 (`package.json`, `package-lock.json`,
  `tauri.conf.json` versionCode 3030001, `src-tauri/Cargo.toml`).

## Known limitations

- Not yet proven on a real phone/PC/TV (see Testing). Loudspeaker barge-in
  echo behaviour must be measured on the device; if false interrupts occur,
  keep wake-word interrupt on speaker + full barge-in on earbuds.
- ElevenLabs free-tier character limit; fallback voice is less natural.
- PC → phone clipboard not implemented (companion limitation).
- `.doc`/`.xls` unsupported; XLSX formatting/images/dates not rendered.
- Deep-research reports arrive in chat; ask Main/Auto to save one as a
  document artifact.
- Mission pause not added (existing mission `stop` remains, log kept).
- Digest review queue not added; sensitive facts are simply never
  auto-saved.

## Testing

Run on the build machine (needs `cargo` for the Rust core WASM):

```sh
cd jarvis-studio-gui
npm test                 # full Vitest suite (builds Rust core first)
npm run typecheck
npm run lint
npm run test:contracts
npm run test:release-gate
cargo test --manifest-path core/Cargo.toml
./gradlew :tauri-plugin-phone:testDebugUnitTest   # from src-tauri/gen/android
```

Results on the 2026-12-23 upgrade machine (no `cargo`, no Java):
typecheck pass, lint pass, contracts 52/52 fixtures pass (after pin fix),
release-gate 3/3, build-android-update script tests 5/5, and the new
core-independent unit tests pass (elevenTts 5/5, proactive 4/4,
documents 4/4). Tests that need the Rust core WASM could not run there —
they fail with `jarvis-core …: not loaded`, an environment gap, not a code
regression — and must be run on the PC/build machine. `format:check`
reports 99 pre-existing unformatted files; they were not mass-reformatted.

## Zero-UI photonic redesign (owner design, 2026-12-23)

Main screen rebuilt to the owner's reference: pitch-black obsidian `#030407`,
dark smoked titanium glass `rgba(8,11,18,0.72)` with 20px backdrop blur and
1px `rgba(232,238,245,0.12)` borders (specular `0.24`), Space Grotesk/Inter
UI with uppercase JetBrains Mono 10–11px status labels (both bundled offline
via Fontsource). Centrepiece is a canvas liquid-aurora photonic ribbon
(silver-platinum `#E8EEF5`, ice-cyan `#38BDF8`, sapphire `#2563EB`) —
horizontal at 42% height on PC with the `PHOTONIC CORE // IDLE · HARMONIC
SYNC` label, vertical down the centre on Android. Its motion shows the voice
state (idle/listening/thinking/speaking/interrupted/working). Zero chat
bubbles, corner cards, tool-status bars or mascots on the main screen:
menus in the left ☰ (PC) / 52px top bar (Android, mute + settings right),
chat in the right-edge `CHAT ▴` handle (380px slide-out drawer on PC,
full-height sheet on Android, transcript flattened to plain words), cards
only via menu ▸ Cards overlay, and a floating pill dock (PC 460×52 centred,
Android full-width 52px with 16px margins and `+`) with the 38px
platinum-cyan-sapphire pulse button. All existing functionality and handlers
are preserved; the Blip mascot no longer sits on the home dock.
Files: `src/hud/PhotonicRibbon.jsx`, `src/hud/photonicRibbonState.js`,
`src/hud/photonic.css`, `src/hud/HudApp.jsx`, `src/main.jsx`, `src/index.css`.
Verified on the upgrade machine: typecheck pass, ESLint on changed files
pass, ribbon + PhoneHome tests pass core-free (10 tests); full suite/build
still need `cargo` on the PC. Phone/PC visual proof pending.
