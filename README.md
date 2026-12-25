# MeowLify

> **AI-made project:** MeowLify was made with vibe coding, not by a human writing the code by hand. It was built by prompting an AI coding assistant in natural language and iterating on the result.

A Spotify-inspired desktop music player for the music already stored on your PC.
Everything stays local: MeowLify never uploads your files anywhere.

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
