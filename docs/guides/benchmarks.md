# Reproduce the benchmarks

Run these from the root of the repo. None of them uses an LLM.

## Build and test the four apps

This builds reference solutions for the four benchmark apps, then runs acceptance tests against each over HTTP. For Era alone, nothing is downloaded:

```sh
node benchmarks/harness/runner.ts --stack era --task all --agent scripted --runs 1 \
  --port-base 5100 --out dryrun-era.json
```

```text output
...
[todo/era run 1] PASS build=ok verify=ok agent=0.0s acc=0.0s
...
```

Each app uses its own port, starting at 5100. Results go to the file named by `--out`.

To include Next.js and ArtScript, use `--stack all`. This downloads their npm packages and takes longer:

```sh network
node benchmarks/harness/runner.ts --stack all --task all --agent scripted --runs 1 \
  --port-base 5100 --out dryrun-all.json
```

Scripted runs check that the apps and the harness work. They say nothing about agent cost, so the token and cost fields are empty.

## Compare edit formats

This measures the same 10 edits as slice ops and as JSON Patch:

```sh
node benchmarks/syntax-bakeoff/run.ts
```

## Measure how it scales

This generates apps with 10, 100 and 1,000 screens, then times the same edits on each:

```sh
node benchmarks/scale/run.ts
```

Both overwrite a `results.json` that is committed to the repo. Run `git checkout benchmarks` to restore the published numbers.

## Live runs

The published results come from paid runs with Claude and Codex. The [harness README](https://github.com/naz3eh/era/blob/main/benchmarks/harness/README.md) explains how they work, and [Section 7 of the white paper](https://era.naz3eh.com/#7-early-measured-results-v01) has the results and caveats. These docs do not run them.
