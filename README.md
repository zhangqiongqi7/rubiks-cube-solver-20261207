# Rubik's Cube solver — make.fun rubiks-cube-solver-01

A solver for the 3×3×3 cube that finds short solutions (typically 16–21 moves
for the 16–18-move scrambles in this bounty) within a fixed, deterministic
node budget.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in
`search.mjs`:

- **Phase 1** — depth-first search to the subgroup (all corners and edges
  oriented, middle-slice edges in the middle layer), guided by two pruning
  tables, `(flip, slice)` and `(twist, slice)`, built by breadth-first search.
- **Phase 2** — depth-first search inside the subgroup, guided by
  `(URtoDF, slice2, parity)` and `(URFtoDLF, slice2, parity)` pruning tables.
- **Keep improving** — the search first finds a valid solution, then keeps
  looking for shorter ones until its node budget is spent, so the answer is
  the best the budget reaches rather than the first solution found.
- **Direct + inverse** — every cube is searched twice: once directly, once
  through its inverse (the inverse cube has the same optimal length, but the
  two-phase search finds different lengths within a fixed budget). The
  shorter of the two solutions is kept. This is worth roughly +30 points
  over a single search at the same budget on the practice set.

All work is budgeted by **node counts, never by the clock**, so two runs
produce byte-identical output. No network, no runtime installs, no files read
from outside the repository.

## Files

- `main.ts` — entry point. Reads cubes from `$MAKEFUN_INPUT_DIR` (default
  `/input`) as `<id>/cube.txt`, writes `<id>/solution.txt` under
  `$MAKEFUN_OUTPUT_DIR` (default `/output`). Node 22.
- `search.mjs` — the solver (my own implementation, MIT).
- `cube.mjs` — the cubie model and face turns, reused from cubejs 1.3.2
  (MIT; copyright Petri Lehtinen and Ludovic Fernandez — see `LICENSE` and
  the header in the file). It is used only as a library; the search is mine.

## Practice results (10 cubes, `grade-local --driver process`)

| | score | move lengths |
|---|---|---|
| This entry | **698,131** | 19, 20, 20, 20, 19, 20, 20, 18, 20, 16 |
| House baseline (two-phase 1.0.0, first ≤ 22-move solution) | 585,405 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 |

Runtime on the practice set: about 12 s (table build ~1.5 s, search ~10 s),
well inside the 60 s limit. Repository size: ~35 KB.
