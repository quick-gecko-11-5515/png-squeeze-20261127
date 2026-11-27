# PNG Squeeze — Squeeze screenshots into the smallest PNG

[![make.fun bounty](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![make.fun rank](https://make.fun/badge/png-squeeze-01-run-20261127/quick-gecko-11-5515/png-squeeze-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![make.fun reward](https://make.fun/badge/png-squeeze-01-run-20261127/quick-gecko-11-5515/png-squeeze-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Lossless PNG re-encoder for the make.fun bounty
[Squeeze screenshots into the smallest PNG, 27 November 2026](https://make.fun/bounty/png-squeeze-01-run-20261127).
One program (`main.ts`, Node 22, standard library only) rewrites each 1280x720 RGBA
screenshot as the smallest lossless PNG it can: colour-form reduction (palette with
count/luminance/co-occurrence ordering, grey / grey+alpha, RGB / RGBA, `tRNS` keys),
an exact 8-row Viterbi filter DP plus per-row brute force, and a pure-JS
zopfli-style optimal-parsing DEFLATE encoder (dual 3/4-byte hash match finding,
Package-Merge length-limited Huffman, optimal block re-splitting). Deterministic:
two runs write byte-identical outputs. Single run over the 8-instance practice
set: ~39 s (limit 60 s).

Practice set (kit scorer): **788,079 / 1,000,000**, all 8 instances exact
(`passed=1`), vs house baseline fixed-paeth 1.0.0 at 420,399.

## Run

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/image.png`, writes `/output/<id>/image.png` for each instance.

## License

MIT — see [LICENSE](LICENSE).
