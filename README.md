# MeowLify

> **AI-made project:** MeowLify was made with vibe coding, not by a human writing the code by hand. It was built by prompting an AI coding assistant in natural language and iterating on the result.

A Spotify-inspired desktop music player for the music already stored on your PC.
Your music files never leave your PC. The only thing MeowLify sends out is the
song's cover image, and only when the Discord Rich Presence feature is showing it.
Discord can only display an image from a web link, so the cover is uploaded once to
a free public image host (pomf2.lain.la, with catbox.moe as a fallback) and the
link is cached locally in `%APPDATA%\MeowLify`. If uploading fails, the activity
shows the MeowLify logo instead.

## Just want to use it?

Double-click **MeowLify** on your Desktop or in the Start Menu. That's it - no
terminal window, no commands.

If the shortcuts are missing (new PC, folder moved), double-click
**RunMeFirst.bat** once. It re-creates the Desktop and Start Menu shortcuts for
`dist\MeowLify-win32-x64\MeowLify.exe` with the MeowLify icon.

When MeowLify opens, click **Choose music folder** and pick the folder that holds
your music.

## Features

* Recursive local music-folder scanning
* MP3, M4A, AAC, WAV, FLAC, OGG, OPUS, WebM, AIFF and ALAC file discovery
* Reads title, artist, album, year, duration and embedded album artwork when available
* Search, Liked Songs, Recently played, playlists
* Shuffle / repeat, seek and volume
* Discord Rich Presence: while MeowLify is playing, the song shows as your Discord activity with the song's cover art (needs the Discord desktop app running; covers without artwork fall back to the MeowLify logo)
* Only one window at a time, and library data is cached so opening it again is fast

## Development

```bash
npm install
npm start          # run from source (Electron)
npm run build      # build dist\MeowLify-win32-x64\MeowLify.exe
npm run icon       # redraw assets/icon.ico + assets/icon.png (needs Python + Pillow)
```

## Where your data lives

* Library metadata cache and extracted artwork: `%APPDATA%\MeowLify`
* Music files: wherever you keep them - MeowLify only reads them

Earlier builds were called **Localify**. On first start MeowLify copies the old
`%APPDATA%\localify` cache, artwork and UI state over, so your library, likes and
playlists carry across.

## Notes

Chromium/Electron support for individual audio codecs depends on the installed
Electron build. If a particular format does not play, converting that file to a
browser-supported format such as MP3, AAC/M4A, WAV, OGG or Opus is a practical
workaround.

## Meowluncher

The project root ships a **`meowluncher.json`** manifest. It is the **pass** Meowluncher (the window that lists MeowCord, MeowTube and MeowLify together) checks before it accepts the app, and the launcher takes the card's details from it — so the name, description, icon and colour on the card are edited here, not in Meowluncher.

| Field | Value here | Meaning |
| --- | --- | --- |
| `meowluncher` | `1` | Manifest version (required) |
| `id` | `meowlify` | App id inside Meowluncher |
| `name` / `tagline` | `MeowLify` / `Your local music player` | Text shown on the card |
| `exe` | `dist/MeowLify-win32-x64/MeowLify.exe` | File Meowluncher opens, relative to this folder (so it follows the `npm run build` output) |
| `icon` | `assets/icon.ico` | Card icon, relative to this folder (optional) |
| `accent` | `#3ddc97` | Card colour, `#rrggbb` (optional) |
| `watch.names` | `MeowLify.exe` | Process name that means "running" |
| `watch.dirs` | omitted | Omitted = only processes from the exe's folder count |

When adding MeowLify to Meowluncher, pick `dist\MeowLify-win32-x64\MeowLify.exe`: the launcher looks for `meowluncher.json` up to 4 folders above the picked file, and refuses the app if the manifest is missing or its `exe` points somewhere else.
