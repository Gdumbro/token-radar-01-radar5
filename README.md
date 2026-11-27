[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Gdumbro/token-radar-01-radar5/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Gdumbro/token-radar-01-radar5/reward.svg)](https://make.fun/c/token-radar-01)

# Token Radar — radar-5

A token launch radar for the [make.fun token-radar-01 competition](https://make.fun/c/token-radar-01):
it ranks the protocols whose token does not exist yet by an expected launch value, and shows
a reader how to farm each one.

## What it does

- **Pre-token first.** The 198 launch-eligible pre-token protocols lead the board, ranked by
  expected launch value (ELV = fitted implied value × peer token odds). Traded, token-recorded
  and monitor-only protocols sit below as comps, with launch-attributable values scaled
  proportionally under the smallest eligible ELV — a token that already trades can never
  lead the launch board.
- **A fitted model, measured honestly.** The value model is fitted at run time on the 128
  traded protocols with a market cap above zero: log10(fitted) = intercept + slope·log10(TVL)
  − 1.0·clip(change_7d, −20, 20)/100 − 0.10·(log10(age + 30) − log10(395)). Held-out R² is
  0.141 / 0.180 on two 5-fold partitions, 0.177 leave-one-out, 0.158 on a time split — weak
  out of sample, and the dashboard says so with the numbers. Token odds are peer rates by
  age bucket, shrunk toward the global rate (Brier 0.2117 vs 0.2488 baseline).
- **Costed farm plans.** Every row carries concrete steps with costs and times, a break-even
  odds, a FARM / THIN / SKIP verdict and a farm cost per active hour.
- **Uncertainty on every row.** Each row shows a value band and a rank range built from the
  model's held-out error (MdAPE ~87%), labelled as estimates.
- **Audit ledger.** All 758 protocols are accounted for (198 eligible + 144 monitor + 128
  traded + 288 token-recorded), watchlist 40/40, in the Model & audit tab.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

Node 22+, standard library only. The program reads the sealed snapshot, writes the ranked
board to `out/board.json`, the dashboard data to `out/data.js`, copies `dashboard/` and
`screenshots/` to `out/`, and writes `out/dossier.json`. Two runs write byte-identical output.
