#!/bin/bash
# Run by the deploy workflow after the build: puts the files of the versions before this one beside the new ones in
# dist/assets (their names hold a hash of what is in them, so they never collide), for pages that are still open.
#   kept/live  the files of the version that is live now      kept/old  those of earlier ones, until a week after they were replaced
# `kept` comes from the last deploy (the workflow's cache). Without it, the version before (BEFORE, a commit) is built again.
# None of this may stop a deploy: what can't be had is left out, and said.
set -u
mkdir -p kept/old
if [ ! -d kept/live ] && [[ "${BEFORE:-}" =~ ^[0-9a-f]{40}$ && ! "$BEFORE" =~ ^0+$ ]]; then
  echo "nothing kept: building $BEFORE"
  was=$(mktemp -d)
  { git cat-file -e "$BEFORE^{commit}" 2>/dev/null || git fetch -q --depth 1 origin "$BEFORE"; } && git worktree add -q --detach "$was/v" "$BEFORE" && ln -s "$PWD/node_modules" "$was/v/node_modules" \
    && (cd "$was/v" && npx --no-install vite build > /dev/null 2>&1) && cp -R "$was/v/dist/assets" kept/live || echo "::warning::The version before could not be built: pages that are open now may miss parts"
  git worktree remove --force "$was/v" 2>/dev/null
fi
# replaced now: their week starts
if [ -d kept/live ]; then find kept/live -type f -exec touch {} + ; cp -Rp kept/live/. kept/old/; fi
find kept/old -type f -mtime +6 -delete
rm -rf kept/live && cp -R dist/assets kept/live || exit 1
n=0; for f in kept/old/*; do [ -f "$f" ] && [ ! -e "dist/assets/${f##*/}" ] && cp "$f" dist/assets/ && n=$((n + 1)); done
echo "$n files of earlier versions kept"
