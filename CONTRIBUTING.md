# Contributing to 3d-synthesia

Use Node.js 24 and pnpm 10.8.0. From the repository root, run

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm dev
```

## Where to work

- The player and library live in `src/main.ts`, `index.html` and `src/style.css`.
- The scene and hand motion live in `src/stage/`. The player uses `src/contract.ts` to control them.
- Keep the OpenPiano submodule in `engine/` unmodified. Put adaptations in this repository.
- Include a licence for every new asset and add a line in `CREDITS.md` naming its creator, source, licence and changes. Put browser notices in `public/licenses/` and link them from `src/credits.html`.

## Before submitting

Run `pnpm check`, `pnpm test` and `pnpm exec vite build`. For interface changes, install Chromium with `pnpm exec playwright install chromium` and run `pnpm test:browser` against the fresh build. Describe what changed and how you verified it.
