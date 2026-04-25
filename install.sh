#!/usr/bin/env bash
# install.sh — install mush-skills into ~/.claude/skills/
#
# Usage:
#   ./install.sh              # install all skills
#   ./install.sh mush-build   # install one skill
#   ./install.sh --check      # report which skills are installed / outdated
#   ./install.sh --uninstall  # remove all mush-* skills from ~/.claude/skills/
#
# Skills are symlinked by default (changes here reflect immediately).
# Pass --copy to hard-copy instead.

set -euo pipefail

SKILLS_DIR="$(cd "$(dirname "$0")/skills" && pwd)"
CLAUDE_SKILLS="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
MODE="link"  # link | copy

# ── Parse args ───────────────────────────────────────────────────────────────

FILTER=""
CHECK=false
UNINSTALL=false

for arg in "$@"; do
    case "$arg" in
        --copy)      MODE="copy" ;;
        --check)     CHECK=true ;;
        --uninstall) UNINSTALL=true ;;
        mush-*)      FILTER="$arg" ;;
        *)           echo "Unknown argument: $arg"; exit 1 ;;
    esac
done

# ── Helpers ───────────────────────────────────────────────────────────────────

green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow(){ printf '\033[33m%s\033[0m\n' "$*"; }
red()   { printf '\033[31m%s\033[0m\n' "$*"; }

# ── Uninstall ─────────────────────────────────────────────────────────────────

if $UNINSTALL; then
    echo "Removing mush-* skills from $CLAUDE_SKILLS ..."
    removed=0
    for skill in "$CLAUDE_SKILLS"/mush-*/; do
        [ -e "$skill" ] || continue
        name=$(basename "$skill")
        rm -rf "$skill"
        yellow "  removed  $name"
        ((removed++)) || true
    done
    echo "Done. Removed $removed skill(s)."
    exit 0
fi

# ── Check ─────────────────────────────────────────────────────────────────────

if $CHECK; then
    echo "Checking mush-skills installation ($CLAUDE_SKILLS) ..."
    ok=0; missing=0; outdated=0
    for src in "$SKILLS_DIR"/mush-*/; do
        name=$(basename "$src")
        dest="$CLAUDE_SKILLS/$name"
        if [ ! -e "$dest" ]; then
            red    "  MISSING   $name"
            ((missing++)) || true
        elif [ -L "$dest" ]; then
            green  "  linked    $name  → $(readlink "$dest")"
            ((ok++)) || true
        else
            # Hard copy — compare SKILL.md modification times
            src_md="$src/SKILL.md"
            dest_md="$dest/SKILL.md"
            if [ "$src_md" -nt "$dest_md" ]; then
                yellow "  OUTDATED  $name  (source is newer)"
                ((outdated++)) || true
            else
                green  "  ok        $name"
                ((ok++)) || true
            fi
        fi
    done
    echo ""
    echo "  $ok installed  |  $outdated outdated  |  $missing missing"
    [ "$missing" -gt 0 ] || [ "$outdated" -gt 0 ] && exit 1 || exit 0
fi

# ── Install ───────────────────────────────────────────────────────────────────

mkdir -p "$CLAUDE_SKILLS"

installed=0; skipped=0

for src in "$SKILLS_DIR"/mush-*/; do
    name=$(basename "$src")
    [ -n "$FILTER" ] && [ "$name" != "$FILTER" ] && continue

    dest="$CLAUDE_SKILLS/$name"

    # After install, mush-architect needs its skills/ subdir populated.
    # We link/copy the whole skills/ tree into mush-architect/skills/
    # so mush-session can discover peer skills without leaving ~/.claude/skills.

    if [ "$MODE" = "link" ]; then
        if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$src" ]; then
            skipped=$((skipped+1))
            continue
        fi
        rm -rf "$dest"
        ln -s "$src" "$dest"
        green "  linked   $name"
    else
        rm -rf "$dest"
        cp -r "$src" "$dest"
        green "  copied   $name"
    fi
    installed=$((installed+1))
done

# Populate mush-architect/skills/ with symlinks to peer skills
# so /mush-session can discover all skills without scanning all of ~/.claude/skills/
ARCH_SKILLS="$CLAUDE_SKILLS/mush-architect/skills"
mkdir -p "$ARCH_SKILLS"
for src in "$SKILLS_DIR"/mush-*/; do
    name=$(basename "$src")
    link="$ARCH_SKILLS/$name"
    if [ ! -e "$link" ]; then
        ln -s "$CLAUDE_SKILLS/$name" "$link" 2>/dev/null || true
    fi
done

echo ""
echo "Installed $installed skill(s)  |  $skipped already up-to-date."
echo "Skills dir: $CLAUDE_SKILLS"
[ -n "$FILTER" ] && echo "Restart Claude Code to pick up the new skill."
[ -z "$FILTER" ] && echo "Restart Claude Code to pick up all ${installed} skill(s)."
