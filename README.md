# Particle Portrait

A small JavaScript project that turns a photo into an animated particle portrait in the browser.

## Run it

From this folder, run:

```bash
python serve.py
```

Then open http://localhost:8000. You can also open `index.html` directly in a browser.

## Controls

- **Replay**: play the portrait animation again
- **Disperse**: scatter the particles
- **Pause**: pause or resume the animation
- **Tune**: adjust particle density and size

Keyboard shortcuts: `R` to replay, `D` to disperse, and `Space` to pause or resume.

## Photo

The project uses `assets/MYPIC.jpeg`. To use a different photo, replace that file and run:

```bash
python embed_image.py
```

This updates `js/portrait-data.js`, which lets the project load the photo when `index.html` is opened directly.
