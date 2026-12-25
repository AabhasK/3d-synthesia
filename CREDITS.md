# Credits

The MIT license in `LICENSE` covers the source code of this repository. The works below keep their own licenses.

**The learned hand movement in `src/stage/motion/pose.json` is for non-commercial use only**, because of the license of its source. Replace that file before any commercial use.

| Work | Authors | License | Use here |
| --- | --- | --- | --- |
| [OpenPiano](https://github.com/qiao/openpiano) | OpenPiano contributors | MIT | The engine: MIDI reading, fingering, hand motion, audio, and the prepared hand mesh. Included as a git submodule in `engine/`. Parts of the hand, sleeve and motion code are adapted from it. |
| [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) | Alexander Holm. Remastered by Chisato Yamauchi (Accurate-Salamander V6.3), tuned by Hiroharu Narikawa, FLAC edition by Jeff Learman, adapted for browsers by OpenPiano | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) | Piano sound. We [converted the samples](public/licenses/samples-opus.txt) to stereo Opus at 96 kbps with FLAC fallback. This app plays it with softer treble and more hall reverb. |
| [Classical Piano MIDI Page](http://www.piano-midi.de) | Bernd Krueger | [CC BY-SA 3.0 DE](https://creativecommons.org/licenses/by-sa/3.0/de/deed.en) | The 332 library pieces. The files are unmodified. |
| [Hand - Realistic](https://www.blender.org/download/demo-files/#assets), Human Base Meshes | Dan Ulrich, Blender Studio | [CC0](https://creativecommons.org/publicdomain/zero/1.0/) | The hands. The skin textures in `public/hand/` are our own, made for this mesh with `art/skin.py`. |
| [FürElise](https://for-elise.github.io) | Ruocheng Wang, Pei Xu, Haochen Shi, Elizabeth Schumann, C. Karen Liu (SIGGRAPH Asia 2024) | [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) | Hand movement. A small network learned it from part of these recordings of 15 pianists. The repository contains the learned weights (`src/stage/motion/pose.json`), not the recordings. |
| [three.js](https://threejs.org) | three.js authors | MIT | Rendering. |
| [Lucide](https://lucide.dev) | Lucide contributors | ISC | Icons. |

Parts of this project were written with AI coding assistants.

## Printed fingers

`src/fingering/printed.json` holds finger numbers from scores of the [Mutopia Project](https://www.mutopiaproject.org) and CC0 scores on MuseScore, found through PDMX. The file is under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The scores and typesetters are listed in [the notice](public/licenses/printed-fingers.txt).

`src/fingering/edited.json` holds finger numbers from MusicXML editions of the printed music. The licenses of those editions are not known, thus the CC BY-SA license does not cover this file. To remove it, delete the file and its use in `src/fingering/printed.ts`.

Sheet engraving uses [Verovio 5.6.0](https://github.com/rism-digital/verovio/tree/version-5.6.0)
by the RISM Digital Center and contributors, unmodified under
[LGPL 3.0 or later](public/licenses/verovio.txt).

## Music composed by AI

The scores in `public/imagined/` are new music by Claude, an AI model of Anthropic. They are under the MIT license of this project.

- `moonlight-4.musicxml` imagines a fourth movement of Beethoven's Moonlight Sonata. It is not a work by Beethoven. It starts from the last two chords of the third movement and quotes short ideas from the first and third movements, which are in the public domain.
- `etude-25-13.musicxml` imagines a thirteenth étude for Chopin's Op. 25. It is not a work by Chopin.

## Sheet music

`public/scores/` holds MusicXML editions of library pieces. The works are in the public domain. Most of the files do not name an editor or a license, see [the notice](public/licenses/scores.txt).
