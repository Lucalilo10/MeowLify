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
* Search, Liked Songs, Recently played, playlists (each playlist has its own search box to filter its songs by title, artist or album; the Spotify playlist picker has a search box too)
* Shuffle / repeat, seek and volume
* Queue panel: Play next / Add to queue from any song's right-click menu, see what is playing and what comes next, drag to reorder or remove queued songs, Clear the queue. With shuffle on, the panel lists the real shuffled play order, and the shuffle control shows a small "on" label
* Discord Rich Presence: while MeowLify is playing, the song shows as your Discord activity with the song's cover art (needs the Discord desktop app running; covers without artwork fall back to the MeowLify logo)
* Spotify (bring your own free Spotify app **Client ID**): the Spotify button at the top right opens a menu and a **Spotify** page under Home. Log in with your Spotify account (read-only access, PKCE — no Client Secret is stored) to search Spotify's catalogue for songs **and public playlists made by anyone** (the **Show playlists in search results** switch under the search box turns playlist results on or off; MeowLify remembers your choice). Playlists in the results can be opened in the Spotify app or **Imported** into MeowLify (its songs are matched against your local files and the ones you have become a MeowLify playlist). Songs can be opened in the Spotify app with **Open in Spotify**, played as a 30-second preview when Spotify offers one, or played with **Play local** when you already have them on your PC; you can also import your own Spotify playlists from the Spotify menu
* **Download** a Spotify search result as an MP3 (same idea as MeowTube): MeowLify asks yt-dlp to find the song on YouTube (`ytsearch1:Artist - Title`), converts it with FFmpeg, writes the Spotify title/artist/album tags and cover art into the file, and saves it in your music folder. The library is rescanned automatically and the song switches to **Play local**. Needs `yt-dlp` and `ffmpeg` installed and on your PATH (MeowTube uses the same tools); songs you already have in your library show **Play local** instead of **Download**. This downloads from YouTube, not from Spotify — Spotify's API does not allow downloading tracks, and full-length Spotify playback cannot run inside MeowLify, so Premium listening in the Spotify app still goes through "Open in Spotify". Only download songs you have the right to download
* Only one window at a time, and library data is cached so opening it again is fast

### Connecting Spotify

1. Open <https://developer.spotify.com/dashboard> and create a free app.
2. Add the Redirect URI `http://127.0.0.1:8888/callback` in the app's settings.
3. In MeowLify click the Spotify button (top right) → **Set up Client ID…** and paste the app's **Client ID** (not a secret, stored only on this PC in `%APPDATA%\MeowLify\spotify.json`).
4. Click **Log in with Spotify** and approve the read-only request in the window that opens.

Search needs an internet connection and a valid login; your local library works offline as before. Spotify limits Development Mode apps to 10 results per search, so MeowLify shows the top 10 matches for each query.

### Downloading songs

1. Install yt-dlp and FFmpeg (for example `winget install yt-dlp.yt-dlp` and `winget install yt-dlp.FFmpeg`) so both are on your PATH.
2. Search Spotify, then press **Download** on a song that is not in your library. The button shows progress and can be clicked again to cancel.
3. When it finishes, the MP3 is saved as `Title - Artist.mp3` in your music folder, tagged with the Spotify title/artist/album plus the YouTube thumbnail as cover art, and added to your library automatically.

## Development

```bash
npm install
npm start          # run from source (Electron)
npm run build      # build dist\MeowLify-win32-x64\MeowLify.exe
npm run icon       # redraw assets/icon.ico + assets/icon.png (needs Python + Pillow)
```

## Where your data lives

* Library metadata cache and extracted artwork: `%APPDATA%\MeowLify`
* Spotify Client ID + login tokens: `%APPDATA%\MeowLify\spotify.json` (log out from the Spotify menu to clear the tokens; use **Change Client ID…** to replace the ID)
* Music files: wherever you keep them - MeowLify reads them and only writes there when you use **Download** (saved as `Title - Artist.mp3` in your music folder)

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
