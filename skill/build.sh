#!/bin/zsh
# Builds skill/apostille.zip (the Claude skill: one folder with SKILL.md). Deterministic: fixed mtime, sorted entries, no extra attrs.
set -e
cd ${0:A:h}
rm -f apostille.zip
TZ=UTC touch -t 202612020000 apostille/SKILL.md
TZ=UTC touch -t 202612020000 apostille
zip -X -q -r apostille.zip apostille
echo "skill/apostille.zip $(shasum -a 256 apostille.zip | cut -c1-16)"
