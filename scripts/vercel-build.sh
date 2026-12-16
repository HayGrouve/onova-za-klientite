#!/bin/sh
# Vercel's build command (vercel.json): push the Convex functions, build the
# app against that deployment, and keep what Convex derives from the jobs built.
#
# - Every deploy: `convex deploy` typechecks and pushes the functions and the
#   schema, runs `pnpm build` with VITE_CONVEX_URL set, and, on a new preview
#   deployment only, seeds it (`seed:preview`).
# - Production only: `counts:backfill` (D105, D106) then builds the job
#   counts and Worker assignment rows of any business that has none yet
#   (`onlyMissing`: a built business isn't re-read, a recount under way isn't
#   restarted). `convex deploy` has no flag for running
#   a function after a production push, so it is a second command (`--prod`
#   is ignored for a production deploy key, and picks production for a project
#   key). It is cheap and idempotent: a business that is already right isn't
#   written. It only schedules the rebuild, so the build doesn't wait for it,
#   and until a business is rebuilt the screens count its jobs from the jobs
#   themselves. (`counts:fillAssignmentSearch`, D109, is a one-time fill of the
#   assignment rows' search text, run by hand once; new and changed rows get it
#   from `syncAssignments`, so a deploy doesn't walk every row.)
# - Production only: `limits:recount` (D139) then does the same for the count of
#   clients. Until a business is counted, its first new client starts the count.
#
# `set -e`: a failed push fails the Vercel build. A failed call after it does
# not: the functions are already live by then, the screens recount an unbuilt
# business themselves, and failing here would leave the new functions behind
# the old app. It is logged loudly instead; re-run it by hand.
set -eu

npx convex deploy --cmd 'pnpm build' --preview-run 'seed:preview'

if [ "${VERCEL_ENV:-}" = "production" ]; then
  for job in counts:backfill limits:recount; do
    echo "convex: scheduling $job on the production deployment"
    if npx convex run "$job" '{"onlyMissing": true}' --prod; then
      echo "convex: $job scheduled"
    else
      echo "convex: WARNING $job failed; run it by hand: npx convex run $job '{}' --prod" >&2
    fi
  done
fi
