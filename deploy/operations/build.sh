#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out=${1:?Specify an absolute output path outside the source tree}
case "$out" in /*) ;; *) exit 2;; esac
test ! -e "$out"
node --test deploy/operations/portal.test.cjs
node -e "require('./node_modules/.pnpm/esbuild@0.28.1/node_modules/esbuild').buildSync({entryPoints:['deploy/operations/portal.cjs'],platform:'node',target:'node22',bundle:true,outfile:process.argv[1]})" "$out"
node -e "const p=require(process.argv[1]); for (const k of ['handler','verifier']) if(typeof p[k]!=='function') process.exit(1)" "$out"
