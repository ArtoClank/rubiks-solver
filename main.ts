// Rubik's Cube solver: Kociemba two-phase, written from scratch.
// Coordinates, pruning tables (BFS at startup) and an IDA* search over the
// two phases, with a fixed node budget per cube (deterministic: no clock).
// Faces U=0 R=1 F=2 D=3 L=4 B=5. Corners URF=0 UFL=1 ULB=2 UBR=3 DFR=4 DLF=5
// DBL=6 DRB=7. Edges UR=0 UF=1 UL=2 UB=3 DR=4 DF=5 DL=6 DB=7 FR=8 FL=9 BL=10 BR=11.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// The six face turns as cubie permutations and orientation deltas, in the
// competition's own subject spec (generator/subject/cube.mjs): cp/co for the
// corners, ep/eo for the edges. newCp[to] = oldCp[cp[to]] and so on.
export const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

export type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

export function identity(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Apply a move transform m to a cubie state, in place on fresh arrays.
export function applyMove(c: Cubie, m: Cubie): Cubie {
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: index face*3 + power (0 = quarter clockwise, 1 = half, 2 =
// counter-clockwise). Built by composing the basic face turn.
const FACE_LETTER = 'URFDLB';
export const MOVE_NAME: string[] = [];
export const MOVES: Cubie[] = [];
for (let f = 0; f < 6; f++) {
  const b = BASIC[f];
  const base: Cubie = { cp: b.cp.slice(), co: b.co.slice(), ep: b.ep.slice(), eo: b.eo.slice() };
  let cur = identity();
  for (let p = 0; p < 3; p++) {
    cur = applyMove(cur, base);
    MOVES.push({ cp: cur.cp.slice(), co: cur.co.slice(), ep: cur.ep.slice(), eo: cur.eo.slice() });
    MOVE_NAME.push(FACE_LETTER[f] + ['', '2', "'"][p]);
  }
}
export const MOVE_FACE = MOVES.map((_, i) => (i / 3) | 0);
// Opposite face pairs: U<->D (0,3), R<->L (1,4), F<->B (2,5).
export const OPP = [3, 4, 5, 0, 1, 2];
// Phase-2 moves: U,U2,U',D,D2,D',R2,L2,F2,B2.
export const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------------------------ facelet input
const F = (face: string, n: number): number => 9 * FACE_LETTER.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function fromFacelets(s: string): Cubie {
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    const [a, b, c] = CORNER_FACELET[i];
    const obs = s[a] + s[b] + s[c];
    let piece = -1;
    for (let p = 0; p < 8; p++) {
      const col = CORNER_COLOR[p];
      if (obs.split('').sort().join('') === col.split('').sort().join('')) { piece = p; break; }
    }
    if (piece < 0) throw new Error('bad corner facelets');
    cp[i] = piece;
    // Orientation: find k with obs = piece colours rotated left by k; co = (-k) mod 3.
    const col = CORNER_COLOR[piece];
    let k = 0;
    for (; k < 3; k++) {
      if (obs[0] === col[k] && obs[1] === col[(k + 1) % 3] && obs[2] === col[(k + 2) % 3]) break;
    }
    co[i] = (3 - k) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const [a, b] = EDGE_FACELET[i];
    const c0 = s[a], c1 = s[b];
    let piece = -1;
    for (let p = 0; p < 12; p++) {
      const col = EDGE_COLOR[p];
      if ((c0 === col[0] && c1 === col[1]) || (c0 === col[1] && c1 === col[0])) { piece = p; break; }
    }
    if (piece < 0) throw new Error('bad edge facelets');
    ep[i] = piece;
    // Reference colour: U/D for a UD edge, F/B for a slice edge. Oriented when
    // it sits on the position's first facelet.
    const col = EDGE_COLOR[piece];
    const ref = piece < 8 ? (col[0] === 'U' || col[0] === 'D' ? col[0] : col[1])
                          : (col[0] === 'F' || col[0] === 'B' ? col[0] : col[1]);
    eo[i] = c0 === ref ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

export function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 8; i++) {
    const piece = c.cp[i];
    const col = CORNER_COLOR[piece];
    const fl = CORNER_FACELET[i];
    // The piece's colour n sits on the position's facelet (n + co) mod 3.
    for (let j = 0; j < 3; j++) out[fl[(j + c.co[i]) % 3]] = col[j];
  }
  for (let i = 0; i < 12; i++) {
    const piece = c.ep[i];
    const col = EDGE_COLOR[piece];
    const fl = EDGE_FACELET[i];
    if (c.eo[i] === 0) { out[fl[0]] = col[0]; out[fl[1]] = col[1]; }
    else { out[fl[0]] = col[1]; out[fl[1]] = col[0]; }
  }
  // Centres.
  for (let f = 0; f < 6; f++) out[9 * f + 4] = FACE_LETTER[f];
  return out.join('');
}

// --------------------------------------------------------------- coordinates
// twist: base-3 over co[0..6]; flip: base-2 over eo[0..10]; slice: the
// combination of the 4 slice-edge slots among 12 (C(12,4)=495).
export function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
export function twistToCo(t: number): number[] {
  const co = new Array<number>(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
export function flipOf(eo: number[]): number {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}
export function flipToEo(t: number): number[] {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = t % 2; sum += eo[i]; t = (t / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
const Cnk: number[][] = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) Cnk[n][k] = 1;
    else if (n < k) Cnk[n][k] = 0;
    else if (n === k) Cnk[n][k] = 1;
    else Cnk[n][k] = Cnk[n - 1][k - 1] + Cnk[n - 1][k];
  }
}
export function sliceOf(ep: number[]): number {
  // Rank of the combination of the 4 slice-edge slots (edges 8..11), with the
  // home combination {8,9,10,11} ranked 0 (494 minus the colex rank).
  let rank = 0, seen = 0;
  for (let slot = 0; slot < 12; slot++) {
    if (ep[slot] >= 8) { rank += Cnk[slot][seen + 1]; seen++; }
  }
  return 494 - rank;
}
export function sliceToEp(rank: number): number[] {
  // Unrank: the 4 slice slots, remaining slots filled with UD edges in order.
  const slots: number[] = [];
  let r = 494 - rank, need = 4;
  for (let slot = 11; slot >= 0 && need > 0; slot--) {
    if (Cnk[slot][need] <= r) { slots.push(slot); r -= Cnk[slot][need]; need--; }
  }
  slots.reverse();
  const ep = new Array<number>(12).fill(-1);
  for (let i = 0; i < 4; i++) ep[slots[i]] = 8 + i;
  let u = 0;
  for (let slot = 0; slot < 12; slot++) if (ep[slot] < 0) ep[slot] = u++;
  return ep;
}
// Factorial number system for permutations.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
export function permToIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
export function indexToPerm(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p.push(avail.splice(q, 1)[0]);
  }
  return p;
}
export function cornerPermOf(cp: number[]): number { return permToIndex(cp); }
export function edgePermOf(ep: number[]): number {
  // Permutation of the 8 UD edges (0..7) among the 8 UD slots (0..7).
  const seq: number[] = [];
  for (let slot = 0; slot < 8; slot++) seq.push(ep[slot]);
  return permToIndex(seq);
}
export function slicePermOf(ep: number[]): number {
  const seq: number[] = [];
  for (let slot = 8; slot < 12; slot++) seq.push(ep[slot] - 8);
  return permToIndex(seq);
}

// Representative cubie states for building move tables.
function repTwist(t: number): Cubie {
  const c = identity();
  c.co = twistToCo(t);
  return c;
}
function repFlip(f: number): Cubie {
  const c = identity();
  c.eo = flipToEo(f);
  return c;
}
function repSlice(s: number): Cubie {
  const c = identity();
  c.ep = sliceToEp(s);
  return c;
}
function repCornerPerm(p: number): Cubie {
  const c = identity();
  c.cp = indexToPerm(p, 8);
  return c;
}
function repEdgePerm(p: number): Cubie {
  const c = identity();
  const seq = indexToPerm(p, 8);
  for (let slot = 0; slot < 8; slot++) c.ep[slot] = seq[slot];
  for (let slot = 8; slot < 12; slot++) c.ep[slot] = slot;
  return c;
}
function repSlicePerm(p: number): Cubie {
  const c = identity();
  const seq = indexToPerm(p, 4);
  for (let slot = 8; slot < 12; slot++) c.ep[slot] = 8 + seq[slot - 8];
  return c;
}

// -------------------------------------------------------------- move tables
// twistMove[2187][18], flipMove[2048][18], sliceMove[495][18],
// cpMove[40320][18], epMove[40320][18], spMove[24][18].
export function buildMoveTables() {
  const twistMove = new Int16Array(2187 * 18);
  const flipMove = new Int16Array(2048 * 18);
  const sliceMove = new Int16Array(495 * 18);
  const cpMove = new Int32Array(40320 * 18);
  const epMove = new Int32Array(40320 * 18);
  const spMove = new Int16Array(24 * 18);
  for (let t = 0; t < 2187; t++) {
    const rep = repTwist(t);
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyMove(rep, MOVES[m]).co);
  }
  for (let f = 0; f < 2048; f++) {
    const rep = repFlip(f);
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(applyMove(rep, MOVES[m]).eo);
  }
  for (let s = 0; s < 495; s++) {
    const rep = repSlice(s);
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(applyMove(rep, MOVES[m]).ep);
  }
  for (let p = 0; p < 40320; p++) {
    const rep = repCornerPerm(p);
    for (let m = 0; m < 18; m++) cpMove[p * 18 + m] = cornerPermOf(applyMove(rep, MOVES[m]).cp);
  }
  for (let p = 0; p < 40320; p++) {
    const rep = repEdgePerm(p);
    for (let m = 0; m < 18; m++) epMove[p * 18 + m] = edgePermOf(applyMove(rep, MOVES[m]).ep);
  }
  for (let p = 0; p < 24; p++) {
    const rep = repSlicePerm(p);
    for (let m = 0; m < 18; m++) spMove[p * 18 + m] = slicePermOf(applyMove(rep, MOVES[m]).ep);
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

// ----------------------------------------------------------- pruning tables
// BFS from the solved coordinate. flipSlicePrun[2048*495], twistSlicePrun
// [2187*495], cpPrun[40320], epPrun[40320], spPrun[24]; -1 = unvisited.
export function bfsCombined(sizeA: number, sizeB: number, moveA: Int16Array, moveB: Int16Array, moves: number[]): Int8Array {
  const total = sizeA * sizeB;
  const table = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx];
    const a = (idx / sizeB) | 0;
    const b = idx % sizeB;
    for (const m of moves) {
      const na = moveA[a * 18 + m];
      const nb = moveB[b * 18 + m];
      const nidx = na * sizeB + nb;
      if (table[nidx] < 0) { table[nidx] = d + 1; queue[tail++] = nidx; }
    }
  }
  return table;
}
export function bfsSingle(size: number, move: Int16Array, moves: number[]): Int8Array {
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx];
    for (const m of moves) {
      const nidx = move[idx * 18 + m];
      if (table[nidx] < 0) { table[nidx] = d + 1; queue[tail++] = nidx; }
    }
  }
  return table;
}

const ALL18: number[] = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

// ------------------------------------------------------------------ search
type Tables = ReturnType<typeof buildMoveTables> & {
  flipSlicePrun: Int8Array; twistSlicePrun: Int8Array;
  cpPrun: Int8Array; epPrun: Int8Array; spPrun: Int8Array;
};

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
// Node budget for a single phase-2 attempt at one G1 state: a bad G1 state
// must not eat the whole cube budget proving it has no short phase 2.
const P2_BUDGET = 400000;

function checkBudget(): boolean {
  if (++nodes > nodeLimit) { aborted = true; return false; }
  return true;
}

// Phase-2 DFS: from a G1 state (cp, ep, sp) to solved, at most maxDepth moves.
// path holds move indices; returns true on success.
export function searchPhase2(T: Tables, cp: number, ep: number, sp: number, depth: number, maxDepth: number, path: number[], prevFace: number, prevPrevFace: number): boolean {
  if (cp === 0 && ep === 0 && sp === 0) return true;
  const h = Math.max(T.cpPrun[cp], T.epPrun[ep], T.spPrun[sp]);
  if (depth + h > maxDepth) return false;
  if (depth === maxDepth) return false;
  // Order candidate moves by the resulting heuristic (lowest first).
  const cand: number[] = [];
  const ch: number[] = [];
  for (const m of P2_MOVES) {
    const f = MOVE_FACE[m];
    if (f === prevFace) continue;
    if (OPP[f] === prevFace && f < prevFace) continue;
    const ncp = T.cpMove[cp * 18 + m];
    const nep = T.epMove[ep * 18 + m];
    const nsp = T.spMove[sp * 18 + m];
    cand.push(m);
    ch.push(Math.max(T.cpPrun[ncp], T.epPrun[nep], T.spPrun[nsp]));
  }
  for (let i = 1; i < cand.length; i++) {
    const m = cand[i], hh = ch[i];
    let j = i - 1;
    while (j >= 0 && ch[j] > hh) { cand[j + 1] = cand[j]; ch[j + 1] = ch[j]; j--; }
    cand[j + 1] = m; ch[j + 1] = hh;
  }
  for (let k = 0; k < cand.length; k++) {
    const m = cand[k];
    const f = MOVE_FACE[m];
    if (!checkBudget()) return false;
    path.push(m);
    const ncp = T.cpMove[cp * 18 + m];
    const nep = T.epMove[ep * 18 + m];
    const nsp = T.spMove[sp * 18 + m];
    if (searchPhase2(T, ncp, nep, nsp, depth + 1, maxDepth, path, f, prevFace)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// Replay a move path from an initial (cp, ep), returning the resulting (cp, ep).
// Used at a G1 leaf to recover the phase-2 coordinates (edgePerm/slicePerm
// are only defined in G1, so they cannot be tracked through phase 1).
export function replayPath(initCp: number[], initEp: number[], path: number[]): { cp: number[]; ep: number[] } {
  let cp = initCp.slice();
  let ep = initEp.slice();
  for (const m of path) {
    const mv = MOVES[m];
    const ncp = new Array<number>(8);
    const nep = new Array<number>(12);
    for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
    for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
    cp = ncp; ep = nep;
  }
  return { cp, ep };
}

// Phase-1 DFS: from (twist, flip, slice) to a G1 state, then phase 2. total is
// the target total length; depth is the phase-1 depth so far. On success,
// `out` holds the full move list.
export function searchPhase1(T: Tables, tw: number, fl: number, sl: number, depth: number, total: number, path: number[], out: number[], prevFace: number, prevPrevFace: number, initCp: number[], initEp: number[], maxP1: number): boolean {
  if (tw === 0 && fl === 0 && sl === 0) {
    // In G1: recover the phase-2 coordinates by replaying the path, then try
    // phase 2 with the remaining moves.
    const rem = total - depth;
    if (rem < 0) return false;
    const { cp, ep } = replayPath(initCp, initEp, path);
    const cpIdx = cornerPermOf(cp);
    const epIdx = edgePermOf(ep);
    const spIdx = slicePermOf(ep);
    const p2: number[] = [];
    const lastFace = path.length > 0 ? MOVE_FACE[path[path.length - 1]] : -1;
    const lastPrev = path.length > 1 ? MOVE_FACE[path[path.length - 2]] : -1;
    const savedLimit = nodeLimit;
    nodeLimit = Math.min(savedLimit, nodes + P2_BUDGET);
    aborted = false;
    const ok = searchPhase2(T, cpIdx, epIdx, spIdx, 0, rem, p2, lastFace, lastPrev);
    const hitGlobal = nodes >= savedLimit;
    nodeLimit = savedLimit;
    if (hitGlobal) { aborted = true; return false; }
    aborted = false;
    if (ok) {
      out.push(...path, ...p2);
      return true;
    }
    return false;
  }
  const h = Math.max(T.flipSlicePrun[fl * 495 + sl], T.twistSlicePrun[tw * 495 + sl]);
  // Prune on the phase-1 depth limit (not the total): a branch that cannot
  // reach G1 within maxP1 moves is dead, however much total length is left.
  if (depth + h > maxP1) return false;
  if (depth >= maxP1) return false;
  for (let m = 0; m < 18; m++) {
    const f = MOVE_FACE[m];
    if (f === prevFace) continue;
    if (OPP[f] === prevFace && f < prevFace) continue;
    if (!checkBudget()) return false;
    path.push(m);
    const ntw = T.twistMove[tw * 18 + m];
    const nfl = T.flipMove[fl * 18 + m];
    const nsl = T.sliceMove[sl * 18 + m];
    if (searchPhase1(T, ntw, nfl, nsl, depth + 1, total, path, out, f, prevFace, initCp, initEp, maxP1)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// Find the shortest solution up to maxLen, within the node budget. Returns
// the move list, or null when the budget ran out before one was found.
// Find one solution of length at most maxLen, within the node budget. A
// single dive (no iteration over shorter totals), so no budget is spent
// proving shorter lengths impossible. Returns the move list, or null when
// the budget ran out or no solution of that length exists.
export function searchUpTo(T: Tables, start: Cubie, maxLen: number, budget: number): number[] | null {
  const tw = twistOf(start.co), fl = flipOf(start.eo), sl = sliceOf(start.ep);
  const h1 = Math.max(T.flipSlicePrun[fl * 495 + sl], T.twistSlicePrun[tw * 495 + sl]);
  if (h1 > maxLen) return null;
  const savedLimit = nodeLimit;
  nodeLimit = nodes + budget;
  aborted = false;
  // Single phase-1 dive to depth 12: G1 states are tried in depth-first
  // order as they are reached (the first ones reached solve within maxLen).
  const out: number[] = [];
  const found = searchPhase1(T, tw, fl, sl, 0, maxLen, [], out, -1, -1, start.cp, start.ep, Math.min(12, maxLen));
  nodeLimit = savedLimit;
  aborted = false;
  return found ? out : null;
}

// Solve one cube: secure a solution, then keep improving while budget lasts.
export function solveCube(T: Tables, cube: Cubie, budget: number): number[] {
  const startNodes = nodes;
  // Secure a solution first: searchUpTo returns as soon as one is found, so
  // the full budget here is only a cap, not a spend.
  let best = searchUpTo(T, cube, 22, budget);
  if (best === null) throw new Error('no solution found within budget');
  let remaining = budget - (nodes - startNodes);
  while (best.length > 15 && remaining > 20000) {
    const target = best.length - 1;
    const before = nodes;
    const sol = searchUpTo(T, cube, target, remaining);
    remaining -= (nodes - before);
    if (sol !== null && sol.length < best.length) {
      best = sol;
    } else {
      break;
    }
  }
  return best;
}

// -------------------------------------------------------------------- main
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const mt = buildMoveTables();
  const flipSlicePrun = bfsCombined(2048, 495, mt.flipMove, mt.sliceMove, ALL18);
  const twistSlicePrun = bfsCombined(2187, 495, mt.twistMove, mt.sliceMove, ALL18);
  const cpPrun = bfsSingle(40320, mt.cpMove, P2_MOVES);
  const epPrun = bfsSingle(40320, mt.epMove, P2_MOVES);
  const spPrun = bfsSingle(24, mt.spMove, P2_MOVES);
  const T: Tables = { ...mt, flipSlicePrun, twistSlicePrun, cpPrun, epPrun, spPrun };
  // Fixed node budget per cube (deterministic). Tuned so the whole set fits
  // well inside 60 s on this machine.
  const perCube = Number(process.env.SOLVER_NODES_PER_CUBE ?? 8000000);
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    nodes = 0;
    const moves = solveCube(T, cube, perCube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
