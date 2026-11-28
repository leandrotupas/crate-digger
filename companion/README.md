# Crate Digger companion

A small command-line tool that runs on your computer next to Crate Digger. It reads your music folder, which the browser cannot do.

It:
- reads each file's tags and length;
- estimates **BPM** and **key** from the audio, or uses the BPM and key tags already in the file;
- matches files to tracks you saved, by file path, then artist/title/version from tags or the file name (`Artist - Title (Version).wav`);
- fills in file paths, formats, lengths, BPM and key;
- can add files that are not saved yet, as **In Library**;
- reports possible duplicate audio files.

Nothing changes until you add `--apply`. BPM and key from the audio are saved as **estimated**, so you can see and correct them in the app. Values you already entered are kept unless you add `--overwrite`.

## Requirements

- Node.js 22.13 or newer (the same as the app)
- **FFmpeg**, with `ffmpeg` and `ffprobe` on your PATH. On Windows: `winget install Gyan.FFmpeg`, then open a new terminal.
- Crate Digger running (`npm.cmd start`) unless you use `--offline`

## Use

From the `crate-digger` folder, while the app is running in another terminal:

```bash
npm.cmd run companion -- "D:\Music" --user yancy
```

This is a dry run: it lists what would change. To write the changes:

```bash
npm.cmd run companion -- "D:\Music" --user yancy --apply
```

To also add unsaved files and mark matched tracks as In Library:

```bash
npm.cmd run companion -- "D:\Music" --user yancy --apply --add-missing --mark-in-library
```

It asks for your password, or reads it from `CRATE_DIGGER_PASSWORD`. Run `npm.cmd run companion -- --help` for all options.

The first scan analyses about 60 seconds of each file and can take a while for a big folder. Results are cached in `.crate-digger-companion-cache.json` in your home folder, so later scans only analyse new or changed files.

## Accuracy

The estimates are simple and fast:
- **Tempo:** onset autocorrelation, reported between 85 and 180 BPM. Half-time and double-time can still be confused on sparse tracks.
- **Key:** a chroma profile matched against Krumhansl–Kessler key profiles. It can mix up a key with its relative major or minor, or with the key a fifth away.

Treat them as a starting point. Use tags from your store or rekordbox where you have them: file tags take priority, and Library → Import reads rekordbox's analysed BPM and key from its XML or TXT exports.
