# Rubik's Cube Solver (make.fun — rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase solver written from scratch in TypeScript (Node 22, no
dependencies, no network). It solves the ten 3×3 practice cubes in one run in
about 8 s on a development machine, well inside the 60 s limit.

## How it works

- **Model.** Cubie representation (`cp/co/ep/eo`). The 18 half-turn-metric
  moves are built by composing the six basic face turns. Facelets are parsed
  with the same corner/edge orientation convention as the competition's
  subject spec.
- **Coordinates.** twist (2187), flip (2048), slice (495), corner permutation
  (40320), edge permutation (40320) and slice permutation (24), with move
  tables for all 18 moves (phase 1) and the 10 G1 moves (phase 2).
- **Pruning tables** computed by BFS at startup: flip×slice, twist×slice,
  corner-perm, edge-perm and slice-perm. Phase-1 depth is bounded by the
  phase-1 heuristic (`depth + h > maxP1`); a G1 state's phase-2 distance is
  bounded by the max of the three phase-2 tables.
- **Search.** IDA* two-phase. Phase 1 drives (twist, flip, slice) to zero;
  at a G1 leaf the path is replayed to recover (corner perm, edge perm) and
  phase 2 finishes with the 10 G1 moves. The search is governed by a fixed
  **node budget** per cube, so it is deterministic — two runs write identical
  bytes — and runs at a speed independent of wall-clock timing.
- **Improvement.** After a ≤22-move solution is secured, the solver retries
  with a one-move-shorter cap while budget remains.

## Practice results (kit practice set, `grade-local --driver process`)

| cube | moves | par |
|------|-------|-----|
| i001 | 21 | 16 |
| i002 | 20 | 14 |
| i003 | 20 | 15 |
| i004 | 21 | 14 |
| i005 | 21 | 16 |
| i006 | 21 | 14 |
| i007 | 21 | 16 |
| i008 | 19 | 15 |
| i009 | 20 | 15 |
| i010 | 21 | 15 |

**Practice score: 630,309** (mean per-cube points 630.309 × 1000).
House baseline (make.fun two-phase 1.0.0) practice score: **585,405**.
The solver beats the baseline by 44,904 points.

Total runtime on the practice set: ~8 s (limit 60 s). Deterministic: two
runs produce byte-identical `solution.txt` files.

## Usage

Run with Node 22, `MAKEFUN_INPUT_DIR` pointing at the input directory
(10 subdirectories `i001`–`i010`, each with `cube.txt`) and
`MAKEFUN_OUTPUT_DIR` for the output:

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

Each `solution.txt` holds the moves whitespace-separated (half-turn metric).
The per-cube node budget can be raised or lowered with
`SOLVER_NODES_PER_CUBE` (default 8,000,000).
