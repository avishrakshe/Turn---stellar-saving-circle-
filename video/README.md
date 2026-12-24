# Demo video

The source of Turn's 66-second demo video: 1080p, 60 frames per second, made entirely with code.

| File | What it is |
|---|---|
| `index.html` | The whole video as one page. `render(t)` draws the exact frame at `t` seconds |
| `music.py` | The soundtrack, synthesised with numpy. No samples |
| `render.mjs` | Captures every frame in Chrome and joins them with ffmpeg |
| `screens/` | Real app screens, captured during a demo circle on testnet |

The transaction hashes in it come from `deployments/demo-latest.json`.

```sh
npm ci --prefix app                     # the fonts
npm ci --prefix video
cd video
node render.mjs turn-demo.mp4           # the whole video
node render.mjs shots 8.2 18.5 40       # only these moments, as PNGs
```

You need Chrome (set `CHROME_PATH` if it isn't found), ffmpeg, and Python with numpy.
