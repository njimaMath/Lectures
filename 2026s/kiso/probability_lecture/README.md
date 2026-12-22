# Probability Lecture Video Pipeline
Builds a slide-based MP4 from `class1.html` with offline MathJax + fonts.

## Prereqs
- Node.js 18+ (use `node --version`)
- `ffmpeg` + `ffprobe` in PATH, or place them in `tools/ffmpeg/`
- Playwright Chromium
- Optional: `OPENAI_API_KEY` for TTS (silence fallback if missing)

## One-time setup
Run these commands from `Lectures/probability_lecture/`:

1. Install JS deps:
   `npm.cmd install`
2. Install Chromium:
   `npx.cmd playwright install chromium`
3. Vendor offline assets:
   `npm run make-video -- --vendor`

## Build
`npm run make-video`

## Outputs
- `dist/class1.mp4`
- `dist/class1.vtt`
- `dist/chapters.txt`
- `dist/frames/` (PNG slides)
- `dist/audio/` (per-slide WAV)
- `dist/scripts/` (per-slide narration)

## Customization
Pass flags after `--`:
- `--input <path>` (default: `class1.html`)
- `--outdir <path>` (default: `dist`)
- `--width <px>` / `--height <px>` (default: 1920x1080)
- `--fps <n>` (default: 30)
- `--crossfade <sec>` (default: 0.5)
- `--min-seconds <sec>` (default: 4)
- `--pause-seconds <sec>` (default: 0.25)
- `--words-per-minute <n>` / `--chars-per-second <n>`
- `--voice <name>` (OpenAI TTS, default `alloy`)
- `--tts-model <model>` (default `gpt-4o-mini-tts`)
- `--no-tts` (force silence)
- `--ffmpeg <path>` / `--ffprobe <path>` (explicit binary paths)
