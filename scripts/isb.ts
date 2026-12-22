#!/usr/bin/env bun
// isb for this checkout's own sandbox: sets its name (infra/src/checkout.ts),
// which isb.yaml takes from the environment, then runs isb with the arguments
// given.
//
//   scripts/isb.ts ps
//   scripts/isb.ts exec dev -- bun test packages/server
import { isb, main } from "../infra/src/checkout.ts"

main(() => isb(process.argv.slice(2)))
