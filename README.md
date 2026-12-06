# Rubik's Cube Solver

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/picusoi466-bit/rubiks-cube-solver-2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/picusoi466-bit/rubiks-cube-solver-2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers 10 scrambled cubes as short as it can, in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in `main.ts`
(Node 22, standard library only):

- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` with an
  iterative-deepening search pruned by slice/twist and slice/flip tables.
- **Phase 2** finishes inside the subgroup, pruned by corner/edge permutation
  tables.
- The driver first secures a solution of at most 20 moves for every cube, then
  spends a fixed, deterministic **node budget** (never the wall clock) trying
  to shorten each cube toward 19 and 18 moves, best solution kept.
- Every candidate solution is verified by replaying it on the cube before it
  is written out, so an answer is never a non-solving scramble.

The search counts nodes, never reads the clock, and is fully deterministic:
two runs write byte-identical outputs.

## Run

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`), one wall budget of
60 seconds for the whole set of 10 cubes.

## License

MIT — see [LICENSE](LICENSE).
