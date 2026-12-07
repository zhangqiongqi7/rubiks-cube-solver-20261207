// My own implementation of Herbert Kociemba's two-phase algorithm for the 3x3x3 cube
// (Kociemba 1992; the coordinate design follows the one cubejs 1.3.2 popularised).
// The cube model (cube.mjs) is the kit's shared MIT cubie model, used as a library.
// The search below is written from scratch: its tables, its pruning and its driver
// are my own, and it differs from the house baseline (which stops at its first
// solution of at most 22 moves) in that it keeps searching for shorter solutions
// until a deterministic node budget is spent, and orders its moves by how much
// they reduce the pruning estimate, so good solutions are found early and prune
// the rest of the search.
//
// Phase 1 reaches the subgroup <U, D, R2, F2, L2, B2> (corner orientation 0,
// edge orientation 0, middle-slice edges in the middle layer). Phase 2 solves
// inside that subgroup. Moves are numbered face*3+power (power 0 quarter turn,
// 1 half turn, 2 counter-quarter); the half-turn metric counts each as one move.
//
// Determinism: every table is built by fixed-order breadth-first search, every
// search is bounded by a node count (never the clock), and every move order is a
// fixed function of the position. Two runs write the same bytes.

import { BASIC, Cube } from './cube.mjs';

// ---------------------------------------------------------------- combinatorics

/** Binomial coefficient C(n, k); 0 when k is out of range. */
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}

function fact(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/**
 * Index of a subset of pieces among N positions.
 * pieces: the cubie numbers in the subset, in increasing order (length k).
 * Encoding: index = comb * k! + perm, where comb is the combination index of
 * the positions holding the subset (positions p[0] < ... < p[k-1] in increasing
 * order, comb = sum Cnk(p[j], j+1)), and perm is the Lehmer code of the pieces
 * in position order (relative to the sorted subset).
 * get(permArray) reads a cube's permutation; set(index) builds a permutation
 * array holding the subset as the index says and -1 elsewhere (a wildcard the
 * move tables ignore, exactly as the subset's pieces move).
 */
function subsetIndex(pieces, nPos) {
  const k = pieces.length;
  const kFact = fact(k);
  const inSet = new Uint8Array(nPos);
  for (const p of pieces) inSet[p] = 1;
  /** Positions of the subset's pieces, and the pieces in that order. */
  function read(perm) {
    const pos = [];
    const order = [];
    for (let j = 0; j < nPos; j++) {
      if (inSet[perm[j]]) {
        pos.push(j);
        order.push(perm[j]);
      }
    }
    return { pos, order };
  }
  function combOf(perm) {
    const { pos } = read(perm);
    let comb = 0;
    for (let j = 0; j < k; j++) comb += Cnk(pos[j], j + 1);
    return comb;
  }
  function permOf(perm) {
    const { order } = read(perm);
    let permIdx = 0;
    const rest = pieces.slice();
    for (let j = 0; j < k; j++) {
      const at = rest.indexOf(order[j]);
      permIdx = permIdx * (k - j) + at;
      rest.splice(at, 1);
    }
    return permIdx;
  }
  function place(comb, permIdx, perm) {
    // Decode the combination: positions, largest first.
    const pos = new Array(k);
    let c = comb;
    for (let j = k - 1; j >= 0; j--) {
      let p = j;
      while (Cnk(p + 1, j + 1) <= c) p++;
      pos[j] = p;
      c -= Cnk(p, j + 1);
    }
    // Decode the permutation: factorial number system.
    const rest = pieces.slice();
    const order = new Array(k);
    for (let j = 0; j < k; j++) {
      const d = (permIdx / fact(k - 1 - j)) | 0;
      order[j] = rest[d];
      rest.splice(d, 1);
      permIdx %= fact(k - 1 - j);
    }
    for (let j = 0; j < nPos; j++) perm[j] = -1;
    for (let j = 0; j < k; j++) perm[pos[j]] = order[j];
    return perm;
  }
  return {
    size: Cnk(nPos, k) * kFact,
    get(perm) {
      return combOf(perm) * kFact + permOf(perm);
    },
    combOf,
    permOf,
    set(index, perm) {
      return place((index / kFact) | 0, index % kFact, perm);
    },
    place,
  };
}

// ---------------------------------------------------------------- coordinates

const N_TWIST = 2187; // 3^7 corner orientations
const N_FLIP = 2048; // 2^11 edge orientations
const N_SLICE = 495; // C(12,4) positions of the middle-slice edges
const SLICE_GOAL = 494; // middle edges in positions 8..11: C(8,1)+C(9,2)+C(10,3)+C(11,4)
const N_SLICE2 = 24; // 4! orders of the middle-slice edges
const N_URFtoDLF = 20160; // C(8,6)*6! corner subset
const N_URtoDF = 20160; // C(8,6)*6! edge subset, inside the subgroup
const N_PARITY = 2;

const MIDDLE_EDGES = [8, 9, 10, 11]; // FR, FL, BL, BR
const CORNERS_URFtoDLF = [0, 1, 2, 3, 4, 5];
const EDGES_URtoDF = [0, 1, 2, 3, 4, 5];

const idxURFtoDLF = subsetIndex(CORNERS_URFtoDLF, 8);
const idxURtoDF = subsetIndex(EDGES_URtoDF, 12);
const idxSlice = subsetIndex(MIDDLE_EDGES, 12);

const twistGet = (cube) => {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
  return v;
};
const twistSet = (cube, v) => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    cube.co[i] = v % 3;
    parity += cube.co[i];
    v = (v / 3) | 0;
  }
  cube.co[7] = (3 - (parity % 3)) % 3;
  return cube;
};
const flipGet = (cube) => {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
  return v;
};
const flipSet = (cube, v) => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    cube.eo[i] = v % 2;
    parity += cube.eo[i];
    v = (v / 2) | 0;
  }
  cube.eo[11] = (2 - (parity % 2)) % 2;
  return cube;
};
const sliceGet = (cube) => idxSlice.combOf(cube.ep);
const sliceSet = (cube, s) => {
  idxSlice.place(s, 0, cube.ep);
  return cube;
};
const slice2Get = (cube) => {
  // Lehmer code of the middle edges in position order.
  const order = [];
  for (let j = 0; j < 12; j++) if (cube.ep[j] >= 8) order.push(cube.ep[j]);
  let v = 0;
  const rest = MIDDLE_EDGES.slice();
  for (let j = 0; j < 4; j++) {
    const at = rest.indexOf(order[j]);
    v = v * (4 - j) + at;
    rest.splice(at, 1);
  }
  return v;
};
const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
/** A quarter turn flips corner parity; a half turn does not. */
const parityAfter = (parity, m) => parity ^ (m % 3 === 1 ? 0 : 1);

/** The moves allowed after a move of face f (no face twice running; opposite faces only in the order U D, R L, F B). */
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)),
);

const T = {};

/** A move table: table[coord * 18 + move] = the coordinate after the move. */
function moveTable(size, set, get, corners) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

/** Breadth-first distances from `start` over the given moves; 255 means unreachable (never happens here). */
function pruningTable(size, moves, next, start = 0) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

/** Builds every table once. */
export function initTables() {
  if (T.ready) return;
  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  // Orientation + slice move tables (phase 1).
  T.twist = moveTable(N_TWIST, twistSet, twistGet, true);
  T.flip = moveTable(N_FLIP, flipSet, flipGet, false);
  T.slice = moveTable(
    N_SLICE,
    (cube, i) => {
      sliceSet(cube, i);
      cube.co.fill(0);
      cube.cp = [0, 1, 2, 3, 4, 5, 6, 7];
      cube.eo.fill(0);
      return cube;
    },
    sliceGet,
    false,
  );
  // Middle-slice order (phase 2): only the subgroup moves are ever applied.
  T.slice2 = new Int32Array(N_SLICE2 * 18);
  {
    const cube = new Cube();
    for (let i = 0; i < N_SLICE2; i++) {
      // Middle edges in the order the index says, in positions 8..11.
      let v = i;
      const rest = MIDDLE_EDGES.slice();
      const order = new Array(4);
      for (let j = 0; j < 4; j++) {
        const d = (v / fact(3 - j)) | 0;
        order[j] = rest[d];
        rest.splice(d, 1);
        v %= fact(3 - j);
      }
      for (const m of MOVES2) {
        cube.ep = [0, 1, 2, 3, 4, 5, 6, 7, order[0], order[1], order[2], order[3]];
        cube.eo.fill(0);
        cube.cp = [0, 1, 2, 3, 4, 5, 6, 7];
        cube.co.fill(0);
        const face = BASIC[(m / 3) | 0];
        for (let k = 0; k <= m % 3; k++) cube.edgeMultiply(face);
        T.slice2[i * 18 + m] = slice2Get(cube);
      }
    }
  }
  // Permutation move tables (phase 2).
  T.URFtoDLF = moveTable(
    N_URFtoDLF,
    (cube, i) => {
      idxURFtoDLF.set(i, cube.cp);
      cube.co.fill(0);
      cube.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      cube.eo.fill(0);
      return cube;
    },
    (cube) => idxURFtoDLF.get(cube.cp),
    true,
  );
  T.URtoDF = moveTable(
    N_URtoDF,
    (cube, i) => {
      idxURtoDF.set(i, cube.ep);
      cube.eo.fill(0);
      cube.cp = [0, 1, 2, 3, 4, 5, 6, 7];
      cube.co.fill(0);
      return cube;
    },
    (cube) => idxURtoDF.get(cube.ep),
    false,
  );
  // Phase-1 pruning: (flip, slice) and (twist, slice). The goal state is
  // flip/twist 0 with the middle edges in the middle layer (slice 494), so
  // the breadth-first search starts there, not at index 0.
  T.sliceFlip = pruningTable(
    N_FLIP * N_SLICE,
    allMoves,
    (i, m) => {
      const slice = i % N_SLICE;
      const flip = (i / N_SLICE) | 0;
      return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
    },
    SLICE_GOAL,
  );
  T.sliceTwist = pruningTable(
    N_TWIST * N_SLICE,
    allMoves,
    (i, m) => {
      const slice = i % N_SLICE;
      const twist = (i / N_SLICE) | 0;
      return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
    },
    SLICE_GOAL,
  );
  // Phase-2 pruning: (URtoDF, slice2, parity) and (URFtoDLF, slice2, parity).
  T.sliceURtoDFParity = pruningTable(N_URtoDF * N_SLICE2 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.slice2[slice2 * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceURFtoDLFParity = pruningTable(N_URFtoDLF * N_SLICE2 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.slice2[slice2 * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search

/**
 * One solver for one cube. Call search() repeatedly with different node budgets
 * and move orders; best/bestLen carry over, so each pass only keeps shorter
 * solutions. Deterministic: fixed orders, fixed budgets, no clock.
 *
 * Orders: 'fixed' (move number, as the baseline explores), 'greedy' (moves
 * that most reduce the pruning estimate first, ties by move number),
 * 'greedy-rev' (same estimate order, ties by move number reversed).
 */
export function createSolver(cube) {
  initTables();
  const startCube = cube.clone();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const slice0 = sliceGet(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23; // one more than the longest solution we accept
  let spentTotal = 0;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf, urftodlf, slice2, parity) =>
    Math.max(
      T.sliceURtoDFParity[(urtodf * N_SLICE2 + slice2) * 2 + parity],
      T.sliceURFtoDLFParity[(urftodlf * N_SLICE2 + slice2) * 2 + parity],
    );

  // Scratch space for move ordering, one row per search depth (a recursive call
  // must not overwrite the row its caller is iterating). No allocation in the
  // hot loop.
  const candM = Array.from({ length: 64 }, () => new Int8Array(18));
  const candD = Array.from({ length: 64 }, () => new Int8Array(18));

  /** Candidate moves at a node, ordered per `order`. Returns the count. */
  function orderMoves1(depth, last, flip, twist, slice, order) {
    const next = NEXT1[last];
    const rowM = candM[depth];
    const rowD = candD[depth];
    let n = 0;
    if (order === 'fixed') {
      for (let k = 0; k < next.length; k++) rowM[n++] = next[k];
      return n;
    }
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      rowM[n] = m;
      rowD[n] = dist1(T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m]);
      n++;
    }
    // Insertion sort by (dist, move) — ascending move for 'greedy', descending for 'greedy-rev'.
    for (let i = 1; i < n; i++) {
      const m = rowM[i];
      const d = rowD[i];
      let j = i - 1;
      while (j >= 0 && (rowD[j] > d || (rowD[j] === d && (order === 'greedy' ? rowM[j] > m : rowM[j] < m)))) {
        rowM[j + 1] = rowM[j];
        rowD[j + 1] = rowD[j];
        j--;
      }
      rowM[j + 1] = m;
      rowD[j + 1] = d;
    }
    return n;
  }

  function orderMoves2(depth, last, urtodf, urftodlf, slice2, parity, order) {
    const next = NEXT2[last];
    const rowM = candM[depth];
    const rowD = candD[depth];
    let n = 0;
    if (order === 'fixed') {
      for (let k = 0; k < next.length; k++) rowM[n++] = next[k];
      return n;
    }
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      rowM[n] = m;
      rowD[n] = dist2(
        T.URtoDF[urtodf * 18 + m],
        T.URFtoDLF[urftodlf * 18 + m],
        T.slice2[slice2 * 18 + m],
        parityAfter(parity, m),
      );
      n++;
    }
    for (let i = 1; i < n; i++) {
      const m = rowM[i];
      const d = rowD[i];
      let j = i - 1;
      while (j >= 0 && (rowD[j] > d || (rowD[j] === d && (order === 'greedy' ? rowM[j] > m : rowM[j] < m)))) {
        rowM[j + 1] = rowM[j];
        rowD[j + 1] = rowD[j];
        j--;
      }
      rowM[j + 1] = m;
      rowD[j + 1] = d;
    }
    return n;
  }

  /** One search pass. `nodes` is this pass's budget; `order` its move order. */
  function search({ nodes = Infinity, order = 'greedy' } = {}) {
    let spent = 0;
    let stop = false;
    const leafCube = new Cube();

    function phase2(depth, togo, urtodf, urftodlf, slice2, parity, last) {
      if (++spent > nodes) {
        stop = true;
        return false;
      }
      if (togo === 0) return dist2(urtodf, urftodlf, slice2, parity) === 0;
      if (dist2(urtodf, urftodlf, slice2, parity) > togo) return false;
      const n = orderMoves2(depth, last, urtodf, urftodlf, slice2, parity, order);
      const rowM = candM[depth];
      for (let k = 0; k < n; k++) {
        const m = rowM[k];
        path[depth] = m;
        if (
          phase2(
            depth + 1,
            togo - 1,
            T.URtoDF[urtodf * 18 + m],
            T.URFtoDLF[urftodlf * 18 + m],
            T.slice2[slice2 * 18 + m],
            parityAfter(parity, m),
            (m / 3) | 0,
          )
        )
          return true;
        if (stop) return false;
      }
      return false;
    }

    function startPhase2(d1) {
      // The subgroup state is the ORIGINAL cube with the phase-1 moves applied.
      leafCube.cp = startCube.cp.slice();
      leafCube.co = startCube.co.slice();
      leafCube.ep = startCube.ep.slice();
      leafCube.eo = startCube.eo.slice();
      for (let i = 0; i < d1; i++) leafCube.turn(path[i]);
      const urtodf = idxURtoDF.get(leafCube.ep);
      const urftodlf = idxURFtoDLF.get(leafCube.cp);
      const slice2 = slice2Get(leafCube);
      const parity = cornerParity(leafCube);
      const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
      const d2min = dist2(urtodf, urftodlf, slice2, parity);
      for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
        if (phase2(d1, d2, urtodf, urftodlf, slice2, parity, last)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          return;
        }
        if (stop) return;
      }
    }

    function phase1(depth, togo, flip, twist, slice, last) {
      if (++spent > nodes) {
        stop = true;
        return;
      }
      if (togo === 0) {
        if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
        return;
      }
      if (dist1(flip, twist, slice) > togo) return;
      const n = orderMoves1(depth, last, flip, twist, slice, order);
      const rowM = candM[depth];
      for (let k = 0; k < n; k++) {
        const m = rowM[k];
        path[depth] = m;
        phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
        if (stop) return;
      }
    }

    for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
    spentTotal += Math.min(spent, nodes);
    return { moves: best, nodes: spentTotal };
  }

  return {
    search,
    get best() {
      return best;
    },
    get bestLen() {
      return best === null ? null : bestLen;
    },
  };
}

/** The inverse of a cube state: the state that undoes it. A corner's orientation
 * negates (mod 3); an edge's flip is its own inverse. */
export function inverseCube(cube) {
  const inv = new Cube();
  const icp = new Array(8);
  const ico = new Array(8);
  for (let p = 0; p < 8; p++) {
    const piece = cube.cp[p];
    icp[piece] = p;
    ico[piece] = (3 - cube.co[p]) % 3;
  }
  const iep = new Array(12);
  const ieo = new Array(12);
  for (let p = 0; p < 12; p++) {
    const piece = cube.ep[p];
    iep[piece] = p;
    ieo[piece] = cube.eo[p];
  }
  inv.cp = icp;
  inv.co = ico;
  inv.ep = iep;
  inv.eo = ieo;
  return inv;
}

/** Invert a move sequence: reverse the order and invert each move (a quarter turn
 * becomes its counter-quarter; a half turn stays a half turn). If S solves the
 * inverse cube, invertMoves(S) solves the original cube, at the same length. */
export function invertMoves(moves) {
  return moves
    .map((m) => {
      const face = (m / 3) | 0;
      const power = m % 3;
      return face * 3 + (power === 1 ? 1 : 2 - power);
    })
    .reverse();
}

/**
 * Solve a cube by searching it directly and searching its inverse, and keep the
 * shorter solution. The two searches explore different trees (the same optimal
 * length, but the two-phase search finds different lengths within a fixed node
 * budget), so the pair reliably beats either one alone. Node-count budgets only,
 * so the result is deterministic.
 */
export function solveBest(cube, nodesEach) {
  const direct = createSolver(cube).search({ nodes: nodesEach, order: 'fixed' });
  const inverse = createSolver(inverseCube(cube)).search({ nodes: nodesEach, order: 'fixed' });
  let moves = null;
  let viaInverse = false;
  if (direct.moves) moves = direct.moves;
  if (inverse.moves) {
    const inv = invertMoves(inverse.moves);
    if (moves === null || inv.length < moves.length) {
      moves = inv;
      viaInverse = true;
    }
  }
  return { moves, viaInverse, nodes: direct.nodes + inverse.nodes };
}

/** Internals, exported only so the test suite can verify the tables directly. */
export const __test = {
  Cnk,
  subsetIndex,
  twistGet,
  twistSet,
  flipGet,
  flipSet,
  sliceGet,
  sliceSet,
  slice2Get,
  cornerParity,
  idxURFtoDLF,
  idxURtoDF,
  idxSlice,
  SLICE_GOAL,
  N_TWIST,
  N_FLIP,
  N_SLICE,
  N_SLICE2,
  N_URFtoDLF,
  N_URtoDF,
  MOVES2,
  parityAfter,
  tables: T,
  initTables,
};
