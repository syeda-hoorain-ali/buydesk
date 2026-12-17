# BuyDesk walkthrough assets

Captioned draft of a feature walkthrough, for adding a Gemini voiceover.

- `buydesk-walkthrough-draft.mp4`: 66 captioned slides, about 11 minutes, no audio.
- `script.md`: one narration line per slide, with its start time.
- `feature-list.md`: every feature the video covers.
- `captures/`: the 45 screenshots used; `captures.txt` maps labels to the original capture files.
- `tools/slides.py`: slide captions (the narration text). `tools/build.py`: renders frames from `captures/` into `/home/user/wt/frames` and writes an ffmpeg concat list (edit paths before running).

Voiceover idea: generate audio per slide from `tools/slides.py` with a Gemini audio model (read `GEMINI_API_KEY` from the environment, never commit it), set each slide's duration to its audio length, then mux with ffmpeg.
