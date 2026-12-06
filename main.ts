// Rubik's Cube solver — Herbert Kociemba's two-phase algorithm, written from scratch
// for the make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// One run answers ten scrambled cubes (/input/<id>/cube.txt -> /output/<id>/solution.txt)
// inside a single 60 s wall budget, deterministically: every search is cut off by a
// NODE budget, never by the clock, and no randomness, clock, environment or file outside
// /bot, /input, /output is ever read as a source of variation.
//
// Method
// ------
// Phase 1 drives a cube into the subgroup H = <U, D, R2, F2, L2, B2> (edges oriented,
// slice edges in the middle layer) by iterative deepening, pruned by two tables that
// pair the slice coordinate with the corner twist and the edge flip. Phase 2 finishes
// inside H, pruned by corner/edge permutation tables. The tables are built once at
// start-up by breadth-first search over the coordinates; the search itself is a plain
// depth-first iterative deepening over the two phases.
//
// Driver (the part that wins the points): the house baseline stops at its first
// solution of at most 22 moves. We do not. For every cube we first secure a solution
// of at most 22 moves, then try to shorten it — 20 moves, then 19, then 18 — each
// attempt under its own fixed node cap, all attempts together under one global node
// cap, so the whole set stays far inside the 60 s wall on any machine. Cubes whose
// 20-move search was cheapest are tried for 18 moves first: a cheap 20 usually means
// an "easy" cube, and easy cubes are where an 18 hides. Every solution a search
// returns is replayed on the cube and only written out once it is verified solved.
//
// Node 22, standard library only. Run: node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ------------------------------------------------------------------ cube model
//
// A cube is eight corners and twelve edges: cp/ep say which cubie sits in each
// position, co/eo its twist/flip. Faces are U R F D L B (0..5); a move is
// face * 3 + power, power 0 = quarter turn, 1 = half turn, 2 = counter-quarter.
// The six quarter turns below are the standard cubie permutations of the model:
// applying move m to a cube replaces, for every position t, the cubie there by the
// cubie the turn brings in, and adds the turn's twist/flip.

const FACES = 'URFDLB';
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// this = this * turn, corners only (or edges only); the turn's table gives, for each
// destination position, the source position and the orientation added there.
function mulCorners(c, t) {
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = t.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + t.co[to]) % 3;
  }
  c.cp = cp;
  c.co = co;
}
function mulEdges(c, t) {
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = t.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + t.eo[to]) % 2;
  }
  c.ep = ep;
  c.eo = eo;
}

function turnCube(c, m) {
  const t = QUARTER[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    mulCorners(c, t);
    mulEdges(c, t);
  }
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------- facelets <-> cubies
//
// The facelet string is Kociemba's order: faces U R F D L B, nine facelets each,
// read row by row as the face is seen from outside. Corner URF is facelets
// U9 R1 F3, and so on; the tables below list, for each cubie position, the three
// (two) facelet indices that belong to it.

const CORNER_AT = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_AT = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAME = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAME = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    // The orientation is where the U/D colour sits among the three facelets.
    let ori = 0;
    while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_AT[i][(ori + 1) % 3]];
    const b = s[CORNER_AT[i][(ori + 2) % 3]];
    const j = CORNER_NAME.findIndex((cc) => cc[0] === s[CORNER_AT[i][ori]] && cc[1] === a && cc[2] === b);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_AT[i][0]];
    const b = s[EDGE_AT[i][1]];
    let j = EDGE_NAME.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_NAME.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_AT[i][(n + c.co[i]) % 3]] = CORNER_NAME[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_AT[i][(n + c.eo[i]) % 2]] = EDGE_NAME[c.ep[i]][n];
  }
  return out.join('');
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
//
// A coordinate is one number that summarises part of the cube: the corner twist
// (3^7 = 2187), the edge flip (2^11 = 2048), the place of the four slice edges
// FR, FL, BL, BR among the twelve edge slots (12 choose 4 x 4! = 11880), the
// corners URF..DLF among the eight corner slots (8 choose 6 x 6! = 20160), the
// edges UR..DF among the eight non-slice slots (8 choose 6 x 6! = 20160), and the
// two halves of that last one, UR..UL and UB..DF (8 choose 3 x 3! = 1320 each).
// A permutation coordinate is ranked as (combination, permutation): which slots
// the pieces occupy, then their order within those slots (Lehmer code).

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
}
function rotL(a, l, r) {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}
function rotR(a, l, r) {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}

// Rank the pieces start..end of perm (length n): combination part first, then the
// Lehmer code of their order. fromEnd ranks the combination from the far end,
// which is how the slice edges are counted.
function permRank(perm, start, end, fromEnd) {
  const n = perm.length;
  const m = end - start;
  const maxB = FACT[m + 1];
  const our = new Array(m + 1).fill(-1);
  let a = 0;
  let x = 0;
  if (fromEnd) {
    for (let j = n - 1; j >= 0; j--) {
      if (perm[j] >= start && perm[j] <= end) {
        a += cnk(n - 1 - j, x + 1);
        our[m - x] = perm[j];
        x++;
      }
    }
  } else {
    for (let j = 0; j < n; j++) {
      if (perm[j] >= start && perm[j] <= end) {
        a += cnk(j, x + 1);
        our[x] = perm[j];
        x++;
      }
    }
  }
  let b = 0;
  for (let j = m; j >= 0; j--) {
    let k = 0;
    while (our[j] !== start + j) {
      rotL(our, 0, j);
      k++;
    }
    b = (j + 1) * b + k;
  }
  return a * maxB + b;
}

// Inverse of permRank: write the pieces of rank `index` into perm. Positions the
// rank does not name keep -1; callers only ever read the named ones back.
function permUnrank(perm, start, end, fromEnd, index) {
  const n = perm.length;
  const m = end - start;
  const maxB = FACT[m + 1];
  const our = [];
  for (let i = 0; i <= m; i++) our[i] = i + start;
  let b = index % maxB;
  let a = (index / maxB) | 0;
  for (let i = 0; i < n; i++) perm[i] = -1;
  for (let j = 1; j <= m; j++) {
    let k = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (k > 0) {
      rotR(our, 0, j);
      k--;
    }
  }
  let x = m;
  if (fromEnd) {
    for (let j = 0; j < n; j++) {
      const c = cnk(n - 1 - j, x + 1);
      if (a - c >= 0) {
        perm[j] = our[m - x];
        a -= c;
        x--;
      }
    }
  } else {
    for (let j = n - 1; j >= 0; j--) {
      const c = cnk(j, x + 1);
      if (a - c >= 0) {
        perm[j] = our[x];
        a -= c;
        x--;
      }
    }
  }
}

const coordOf = {
  twist(c) {
    let v = 0;
    for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
    return v;
  },
  flip(c) {
    let v = 0;
    for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
    return v;
  },
  sliceEdges(c) {
    return permRank(c.ep, 8, 11, true);
  },
  corners6(c) {
    return permRank(c.cp, 0, 5, false);
  },
  edges6(c) {
    return permRank(c.ep, 0, 5, false);
  },
  edges3a(c) {
    return permRank(c.ep, 0, 2, false);
  },
  edges3b(c) {
    return permRank(c.ep, 3, 5, false);
  },
};
function coordSet(c, name, index) {
  switch (name) {
    case 'twist': {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = index % 3;
        index = (index / 3) | 0;
        c.co[i] = ori;
        parity += ori;
      }
      c.co[7] = (3 - (parity % 3)) % 3;
      return;
    }
    case 'flip': {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = index % 2;
        index = (index / 2) | 0;
        c.eo[i] = ori;
        parity += ori;
      }
      c.eo[11] = (2 - (parity % 2)) % 2;
      return;
    }
    case 'sliceEdges':
      permUnrank(c.ep, 8, 11, true, index);
      return;
    case 'corners6':
      permUnrank(c.cp, 0, 5, false, index);
      return;
    case 'edges6':
      permUnrank(c.ep, 0, 5, false, index);
      return;
    case 'edges3a':
      permUnrank(c.ep, 0, 2, false, index);
      return;
    case 'edges3b':
      permUnrank(c.ep, 3, 5, false, index);
      return;
  }
}

function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------------- tables
//
// Move tables: for each coordinate, the coordinate of the cube after each of the
// 18 moves. Pruning tables: for a pair of coordinates, the fewest moves that can
// still reach the solved pair, found by breadth-first search from zero. The slice
// tables pair the slice with the twist and the flip (phase 1); the phase-2 tables
// pair the corner/edge permutations with the slice-within-the-layer and the corner
// parity. The merge table turns the two 3-edge coordinates back into the 6-edge
// one, so phase 2 can start from the halves phase 1 tracked.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE_EDGES = 11880;
const N_SLICE = 495; // 12 choose 4
const N_SLICE2 = 24; // 4!
const N_CORNERS6 = 20160;
const N_EDGES6 = 20160;
const N_EDGES3 = 1320;
const N_PARITY = 2;

// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f: no face twice running, and opposite
// faces only in the order U D, R L, F B (so U then D is tried, D then U is not).
function nextMoves(last, phase2) {
  const out = [];
  if (phase2) {
    for (const m of MOVES2) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
    }
  } else {
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
    }
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, false));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, true));

const T = {};

function buildMoveTable(corners, name, size) {
  const table = new Int32Array(size * 18);
  const cube = freshCube();
  const apply = corners ? mulCorners : mulEdges;
  for (let i = 0; i < size; i++) {
    coordSet(cube, name, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        apply(cube, QUARTER[j]);
        table[i * 18 + j * 3 + k] = coordOf[name](cube);
      }
      apply(cube, QUARTER[j]); // fourth turn restores the cube
    }
  }
  return table;
}

// Breadth-first distances from 0 over `size` states, `moves` allowed at each
// step, `next(state, move)` the transition. A queue keeps it linear.
function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

function buildTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(true, 'twist', N_TWIST);
  T.flip = buildMoveTable(false, 'flip', N_FLIP);
  T.sliceEdges = buildMoveTable(false, 'sliceEdges', N_SLICE_EDGES);
  T.corners6 = buildMoveTable(true, 'corners6', N_CORNERS6);
  T.edges6 = buildMoveTable(false, 'edges6', N_EDGES6);
  T.edges3a = buildMoveTable(false, 'edges3a', N_EDGES3);
  T.edges3b = buildMoveTable(false, 'edges3b', N_EDGES3);

  // Merge the two 3-edge coordinates into the 6-edge one. Only the 336 values
  // each half takes inside the subgroup are ever looked up, so the table is
  // 336 x 336; a clash (both halves claiming one slot) merges to -1.
  T.merge = new Int32Array(336 * 336);
  const a = freshCube();
  const b = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      coordSet(a, 'edges3a', x);
      coordSet(b, 'edges3b', y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : coordOf.edges6(b);
    }
  }

  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: (slice, twist) and (slice, flip). The slice part of the
  // slice-edges coordinate is its high part (divide by 24).
  T.sliceTwist = buildPruningTable(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.sliceEdges[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruningTable(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.sliceEdges[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (corners6, slice-within-layer, parity) and the same for
  // edges6. A quarter turn flips the corner parity, a half turn does not.
  const parityAfter = (parity, m) => ((m % 3) === 1 ? parity : parity ^ 1);
  T.sliceCornersParity = buildPruningTable(N_SLICE2 * N_CORNERS6 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.corners6[c * 18 + m] * N_SLICE2 + T.sliceEdges[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceEdgesParity = buildPruningTable(N_SLICE2 * N_EDGES6 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.edges6[c * 18 + m] * N_SLICE2 + T.sliceEdges[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// ---------------------------------------------------------------------- search
//
// solveCube(start, maxLength, nodeCap): the shortest solution of at most
// maxLength moves the search finds within nodeCap search nodes, or null. It
// counts nodes, never the clock, so the same call always answers the same way.
// Phase 1 deepens from 0 upward; every phase-1 solution found is handed to
// phase 2, which fills the moves left. With first=true the search stops at the
// first solution it finds; otherwise it keeps going for shorter ones until the
// node cap is spent (not used by the driver: the driver calls with first=true
// at descending lengths instead, which spends the budget where it pays).

function solveCube(start, maxLength, nodeCap, first = true) {
  buildTables();
  const flip0 = coordOf.flip(start);
  const twist0 = coordOf.twist(start);
  const sliceEdges0 = coordOf.sliceEdges(start);
  const slice0 = (sliceEdges0 / 24) | 0;
  const parity0 = cornerParity(start);
  const corners60 = coordOf.corners6(start);
  const edges3a0 = coordOf.edges3a(start);
  const edges3b0 = coordOf.edges3b(start);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE * flip + slice], T.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (edges6, corners6, slice2, parity) =>
    Math.max(
      T.sliceEdgesParity[(N_SLICE2 * edges6 + slice2) * 2 + parity],
      T.sliceCornersParity[(N_SLICE2 * corners6 + slice2) * 2 + parity],
    );

  function phase2(depth, togo, edges6, corners6, slice2, parity, last) {
    if (++spent > nodeCap) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(edges6, corners6, slice2, parity) === 0;
    if (dist2(edges6, corners6, slice2, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const p = (m % 3) === 1 ? parity : parity ^ 1;
      if (
        phase2(
          depth + 1, togo - 1,
          T.edges6[edges6 * 18 + m], T.corners6[corners6 * 18 + m],
          T.sliceEdges[slice2 * 18 + m], p, (m / 3) | 0,
        )
      ) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let corners6 = corners60;
    let slice2 = sliceEdges0;
    let parity = parity0;
    let e3a = edges3a0;
    let e3b = edges3b0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corners6 = T.corners6[corners6 * 18 + m];
      slice2 = T.sliceEdges[slice2 * 18 + m];
      parity = (m % 3) === 1 ? parity : parity ^ 1;
      e3a = T.edges3a[e3a * 18 + m];
      e3b = T.edges3b[e3b * 18 + m];
    }
    const edges6 = T.merge[e3a * 336 + e3b];
    if (edges6 < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(edges6, corners6, slice2 % 24, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edges6, corners6, slice2 % 24, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeCap) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup (both distances zero). Skip the hand-off when the last
      // phase-1 move is already a subgroup move: that solution is found again
      // with a shorter phase 1, so trying it here only repeats work.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.sliceEdges[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodeCap) };
}

// Replay a move list on a cube; true when it ends solved.
function verifies(cube, moves) {
  const c = freshCube();
  c.cp = cube.cp.slice();
  c.co = cube.co.slice();
  c.ep = cube.ep.slice();
  c.eo = cube.eo.slice();
  for (const m of moves) turnCube(c, m);
  return isSolved(c);
}

// ---------------------------------------------------------------------- driver
//
// Node budgets, measured on this machine against the kit's own two-phase
// reference (about 20M search nodes a second; table build about a second and a
// half). A 22-move solution is found in well under a million nodes; a 20-move
// one usually in under 20M, a hard cube in ~120M; a 19 in under 70M when one is
// there at all, and an 18 in under 8M when it is an easy one. The caps below
// follow those measurements, and the global cap keeps the whole set near
// thirty seconds, half the wall, on any machine of this speed.

const SAFETY_CAP = 5_000_000;
const SAFETY_RETRY_CAP = 100_000_000;
const LEN20_CAP = 150_000_000;
const LEN19_CAP = 70_000_000;
const LEN18_CAP = 8_000_000;
// Global improvement budget. Measured spend on the practice set: the 20-move
// round ~183M nodes, the 19-move round ~430M, the 18-move round ~79M, for
// ~695M nodes in ~32 s including table build — half the 60 s wall, so a slower
// grading machine still finishes in time.
const GLOBAL_NODES = 700_000_000;
// A cube whose 20-move search already cost more than this is a hard cube: a
// 19-move two-phase solution is unlikely there, so the 70M-node 19 attempt is
// skipped and the budget goes to the 18-move lottery on the easy cubes instead.
const HARD_CUBE_NODES = 50_000_000;

let budgetLeft = GLOBAL_NODES;

// One shortening attempt: at most `cap` nodes, and never more than the global
// budget still holds. Returns the moves found, or null.
function attempt(cube, maxLength, cap) {
  const allow = Math.min(cap, budgetLeft);
  if (allow <= 0) return null;
  const r = solveCube(cube, maxLength, allow, true);
  budgetLeft -= r.nodes;
  return r.moves;
}

function solveOne(cube) {
  // Safety net: a solution of at most 22 moves, always found fast.
  let best = attempt(cube, 22, SAFETY_CAP);
  if (best === null) {
    // Practically unreachable; a bigger cap is the only sane fallback.
    const r = solveCube(cube, 22, SAFETY_RETRY_CAP, true);
    best = r.moves;
  }
  if (best === null) return { moves: [], cost20: SAFETY_CAP };
  if (!verifies(cube, best)) return { moves: [], cost20: SAFETY_CAP };

  // Shorten toward 20 moves. A failed 20 (cap spent, nothing found) means a
  // hard cube; a 19 is even less likely there, so skip straight to the cheap
  // 18 lottery below. cost20 is the nodes the 20 attempt spent: it both drives
  // that skip and orders the 18-move round (cheapest 20 first). When the global
  // budget is already gone the attempt never runs, and the cube must sort last,
  // never first, so cost20 starts at infinity.
  let cost20 = Infinity;
  let r20 = null;
  if (budgetLeft > 0) {
    r20 = solveCube(cube, 20, Math.min(LEN20_CAP, budgetLeft), true);
    budgetLeft -= r20.nodes;
    cost20 = r20.nodes;
  }
  if (r20 !== null && r20.moves !== null && r20.moves.length < best.length) {
    if (verifies(cube, r20.moves)) best = r20.moves;
  }

  // Shorten toward 19 moves, only when a 20 was found on a cube that was not
  // already expensive to solve.
  if (r20 !== null && r20.moves !== null && cost20 <= HARD_CUBE_NODES && best.length > 19 && budgetLeft > 0) {
    const r19 = solveCube(cube, 19, Math.min(LEN19_CAP, budgetLeft), true);
    budgetLeft -= r19.nodes;
    if (r19.moves !== null && r19.moves.length < best.length) {
      if (verifies(cube, r19.moves)) best = r19.moves;
    }
  }
  return { moves: best, cost20 };
}

// ------------------------------------------------------------------------ main

function main() {
  buildTables();
  const ids = readdirSync(INPUT_DIR).sort();
  const results = [];
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const { moves, cost20 } = solveOne(cube);
    results.push({ id, moves, cost20 });
  }
  // Last round: try 18 moves on the cubes whose 20-move search was cheapest —
  // the easy cubes are where an 18 hides — while the global budget lasts.
  const order = results
    .map((r, i) => ({ i, cost20: r.cost20, len: r.moves.length }))
    .filter((r) => r.len === 19 || r.len === 20)
    .sort((a, b) => a.cost20 - b.cost20);
  for (const { i } of order) {
    if (budgetLeft <= 0) break;
    const r = results[i];
    const cube = cubeFromFacelets(readFileSync(join(INPUT_DIR, r.id, 'cube.txt'), 'utf8').trim());
    const found = attempt(cube, 18, LEN18_CAP);
    if (found !== null && found.length < r.moves.length && verifies(cube, found)) r.moves = found;
  }
  for (const r of results) {
    mkdirSync(join(OUTPUT_DIR, r.id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, r.id, 'solution.txt'), r.moves.map(moveName).join(' ') + '\n');
  }
}

main();
