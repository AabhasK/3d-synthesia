# 3d-synthesia

[![Two hands play Clair de lune on a piano while coloured notes fall onto the keys](docs/demo.webp)](https://3d-synthesia.vercel.app)

**[Try it](https://3d-synthesia.vercel.app)** or [watch the demo with sound](docs/demo.mp4) (16 seconds).

Pick a classical piece, or drop in a MIDI or MusicXML file, and watch two hands play it on a piano in your browser.
Notes fall onto a full 88-key keyboard, and you can change the clothes, the lighting, the note colours and the camera.

Or play yourself: click or touch the piano, or use the letters of your keyboard, and the hands follow you. "With help" gives you chords, a left hand that keeps playing them, and notes that always fit. "Like a piano" lays the keys out as on a real one.

> Early development. The hands and the lighting still change often.

## Run it

You need Node.js 22.12 or later, pnpm 10 and a browser with WebGL 2.

```sh
git clone --recurse-submodules <this repository> 3d-synthesia
cd 3d-synthesia
pnpm install
pnpm dev
```

If you cloned without submodules, run `git submodule update --init --depth 1`. The engine holds the piano recordings, so it is about 300 MB.

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the development server |
| `pnpm check` | Check the types |
| `pnpm build` | Check the types and build into `dist/` |

## How it is made

- `engine/` is [OpenPiano](https://github.com/qiao/openpiano), unmodified and pinned to a commit. It reads MIDI, moves the hands and plays the sound.
- `src/fingering/` chooses the fingers with the cost model of the engine. It follows the numbers of printed scores where we have them, and plays a phrase with the same fingers each time.
- `src/stage/` draws the picture with three.js: piano, falling notes, sparks, hands, clothes, lights and cameras.
- `src/play/` is the page for playing yourself: chords and scales, the live sound, and a worker that plans the hands for each new note.
- `public/imagined/` holds music composed by AI, an imagined fourth movement of the Moonlight Sonata and an imagined Chopin étude, Op. 25 No. 13. It has its own window, apart from the real works.
- `src/contract.ts` is the interface between the picture and the rest of the app.
- The rest of `src/` is the song list, the controls and the player.

MIDI and MusicXML files that you open stay on your device. A MusicXML score plays with its own dynamics, articulation, tempo changes, repeats and finger numbers. Press S to see its sheet music, also for most library pieces.

## Credits and license

The code is under the [MIT license](LICENSE). The recordings, MIDI files and hand mesh have their own licenses and authors, listed in [CREDITS.md](CREDITS.md). The learned hand movement is for non-commercial use only.
