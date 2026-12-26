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

MIDI, MusicXML and ABC files that you open stay on your device. A MusicXML score plays with its own dynamics, articulation, tempo changes, repeats and finger numbers. Press S to see its sheet music, also for most library pieces.

## Let your own assistant compose

Press **Compose with your AI** on the page. Your own Claude or ChatGPT turns its idea of you into a piano piece, and the hands play it. There are two ways:

- **Connector.** Press **Connect to Claude**, which opens [its page in the Claude directory](https://claude.ai/directory/connectors/aabhask-3d-synthesia), or add `https://3d-synthesia.vercel.app/mcp` as a custom connector without sign-in. Then ask for a piece in any chat. The assistant writes ABC notation, the server checks the bars and the reach of each hand, and you get a link that plays the piece. Anyone with the link can open it.
- **Prompt.** Copy the prompt, give it to your assistant and paste the answer. The music stays on your device.

Things to ask when the connector is on:

- "Compose a short nocturne for a rainy evening and play it on the piano."
- "Write a piano piece that shows who I am, and play it."
- "Compose a playful scherzo in G minor, about two minutes long, and play it."

If the page says that a link has no piece, copy the whole link again. If the assistant does not use the piano, turn the connector on in that chat. For other problems, open an [issue](https://github.com/AabhasK/3d-synthesia/issues). The [privacy page](https://3d-synthesia.vercel.app/privacy.html) says what is kept.

To try the connector on your own computer, start the page and run `claude mcp add --transport http piano http://localhost:5173/mcp`. The local server keeps the pieces in memory. On Vercel they are kept in a private Blob store, which you connect to the project.

## Credits and license

3d-synthesia is an independent open source project by AabhasK. It is not made by, affiliated with or endorsed by Synthesia.

The code is under the [MIT license](LICENSE). The recordings, MIDI files and hand mesh have their own licenses and authors, listed in [CREDITS.md](CREDITS.md). The learned hand movement is for non-commercial use only.
