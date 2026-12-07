// A Rubik's Cube solver for make.fun's rubiks-cube-solver-01 bounty.
//
// Herbert Kociemba's two-phase algorithm, implemented from scratch in
// search.mjs: phase 1 reaches the subgroup (all corners and edges oriented, the
// middle-slice edges in the middle layer) with a depth-first search guided by
// (flip, slice) and (twist, slice) pruning tables; phase 2 solves inside the
// subgroup with (URtoDF, slice2, parity) and (URFtoDLF, slice2, parity)
// pruning tables. The search keeps improving: it first finds a valid solution,
// then keeps searching for shorter ones within a fixed node budget.
//
// Each cube is searched twice — directly, and through its inverse (the inverse
// cube has the same optimal length, but the two-phase search finds different
// lengths within a fixed budget) — and the shorter solution is kept. The work
// is budgeted by node counts, never by the clock, so two runs write the same
// bytes. Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solveBest } from './search.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Nodes per search (one direct, one inverse per cube). Fixed, so the run is
// deterministic: about 20M nodes per cube, roughly 10 s for ten cubes —
// comfortably inside the 60 s wall budget even if the grading sandbox runs
// slower than this machine. (A larger budget buys only ~5k more points on
// the practice set and doubles the runtime, so this is the safer trade.)
const NODES_EACH = 10_000_000;

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves } = solveBest(cube, NODES_EACH);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
