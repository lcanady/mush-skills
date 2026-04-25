#!/usr/bin/env ts-node
/**
 * mush-format — expand / compress RhostMUSH softcode
 *
 * Usage:
 *   mush-format expand   [files...]   # compressed .txt or .mush → pretty .mush
 *   mush-format compress [files...]   # pretty .mush → single-line installer .txt
 *
 * When no files are given, expand/compress all src/*.mush in the current project.
 *
 * Place this script at: ~/.claude/skills/mush-format/bin/mush-format.ts
 * Run with: npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts <command> [files]
 */

import * as fs from 'fs';
import * as path from 'path';

const INDENT = '  ';
const LINE_MAX = 78;

// ---------------------------------------------------------------------------
// EXPAND: GMCCG-style recursive body formatter.
//
// Strategy: try compact (single-line) first. Only expand when the expression
// would exceed LINE_MAX. Expansion places each function argument on its own
// indented line with closing )] dedented — matching the GMCCG code style.
//
// Applies to both [func(args)] bracket evaluations and bare func(args) calls.
// Adjacent ][ expressions are always separated onto their own lines.
//
// Commas in literal text strings will also split (we can't distinguish them
// from argument separators). The compress step rejoins them losslessly, but
// a space-after-comma inside a literal string is consumed by trimStart().
// ---------------------------------------------------------------------------

// Split body at ][ boundaries and `;` at depth 0.
function splitSegs(s: string): string[] {
  const segs: string[] = [];
  let cur = '';
  let bd = 0;
  let pd = 0;

  for (let i = 0; i < s.length; i++) {
    const ch  = s[i];
    const nxt = s[i + 1] ?? '';

    cur += ch;

    if      (ch === '[') { bd++; }
    else if (ch === ']') {
      bd--;
      if (nxt === '[' && bd === 0) { segs.push(cur); cur = ''; }
    }
    else if (ch === '(') { pd++; }
    else if (ch === ')') { pd--; }
    else if (ch === ';' && bd === 0 && pd === 0) { segs.push(cur); cur = ''; }
  }

  if (cur.trim()) segs.push(cur);
  return segs;
}

// Split at top-level commas (bracket and paren depth both 0).
function splitArgs(s: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let bd = 0;
  let pd = 0;

  for (const ch of s) {
    if      (ch === '[') bd++;
    else if (ch === ']') bd--;
    else if (ch === '(') pd++;
    else if (ch === ')') pd--;
    else if (ch === ',' && bd === 0 && pd === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  // Always push the last part (may be empty string for trailing comma)
  if (parts.length > 0 || cur) parts.push(cur);
  return parts;
}

// Expand a single expression that is already known to exceed LINE_MAX.
// Works for both [func(args)] and bare func(args) forms.
function expandExpr(expr: string, indent: string): string {
  const startsWithBracket = expr.startsWith('[');

  // Locate first opening paren (at bracket depth 1 for [...], depth 0 for bare)
  let bd = 0;
  let firstParen = -1;
  let endBracket  = expr.length - 1;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '[') bd++;
    else if (ch === ']') {
      bd--;
      if (startsWithBracket && bd === 0) { endBracket = i; break; }
    }
    else if (ch === '(' && (startsWithBracket ? bd === 1 : bd === 0) && firstParen === -1) {
      firstParen = i;
      if (!startsWithBracket) break; // found it, stop scanning for bracket
    }
  }

  if (firstParen === -1) return indent + expr; // no parens — can't split

  // Find ) matching firstParen
  let pd = 0;
  let matchParen = -1;
  for (let i = firstParen; i <= endBracket; i++) {
    const ch = expr[i];
    if (ch === '(') pd++;
    else if (ch === ')') { pd--; if (pd === 0) { matchParen = i; break; } }
  }
  // RhostMUSH allows [func(args] without closing ) — the ] implicitly closes.
  // When matchParen is -1, treat endBracket as the implicit close.
  const implicitClose = matchParen === -1;
  if (implicitClose && !startsWithBracket) return indent + expr; // bare func must have )
  if (implicitClose) matchParen = endBracket;

  const openPart  = expr.slice(0, firstParen + 1);       // [func(  or  func(
  const argsStr   = expr.slice(firstParen + 1, implicitClose ? endBracket : matchParen);
  const closePart = startsWithBracket
    ? (implicitClose ? ']' : expr.slice(matchParen, endBracket + 1))  // ] or )]
    : expr.slice(matchParen, matchParen + 1);             // )
  const rest      = expr.slice(startsWithBracket ? endBracket + 1 : matchParen + 1);

  const args = splitArgs(argsStr);
  if (args.length <= 1) return indent + expr; // nothing to split

  const inner = indent + INDENT;
  const lines: string[] = [];

  // Helper: append lines from expanding an arg, adding a trailing comma
  // to the last line if needed.
  const pushArg = (argStr: string, trailingComma: boolean) => {
    const expanded = expandBody(argStr.trim(), inner);
    const parts = expanded.split('\n');
    parts.forEach((l, i) => lines.push(
      (trailingComma && i === parts.length - 1) ? l + ',' : l
    ));
  };

  // First arg: try keeping it on the same line as openPart.
  const firstArg = args[0].trim();
  const candidate = `${indent}${openPart}${firstArg},`;
  if (candidate.length <= LINE_MAX && !firstArg.includes('\n')) {
    lines.push(candidate);
  } else {
    lines.push(`${indent}${openPart}`);
    pushArg(firstArg, true);
  }

  // Middle args (each needs trailing comma).
  for (let i = 1; i < args.length - 1; i++) {
    pushArg(args[i], true);
  }

  // Last arg (no trailing comma).
  pushArg(args[args.length - 1], false);

  // Closing ) or )].
  lines.push(`${indent}${closePart}`);

  // Anything after the bracket (rare but handle it).
  if (rest.trim()) lines.push(...expandBody(rest.trim(), indent).split('\n'));

  return lines.join('\n');
}

// Main recursive expander: try compact, fall back to GMCCG expansion.
function expandBody(body: string, baseIndent: string): string {
  const b = body.trimStart();
  if (!b) return '';

  // Phase 1: fits on one line — keep compact.
  if ((baseIndent + b).length <= LINE_MAX) return baseIndent + b;

  // Phase 2: split at ][ and ; boundaries; expand each segment.
  const segs = splitSegs(b);
  if (segs.length > 1) {
    return segs.map(s => expandBody(s.trim(), baseIndent)).join('\n');
  }

  // Phase 3: single segment — expand the outermost function.
  return expandExpr(b, baseIndent);
}

// Expand a single compressed line into pretty form.
function expandLine(line: string): string {
  const trimmed = line.trim();

  // @@ MUSH comments — return verbatim (blank lines handled by caller)
  if (trimmed.startsWith('@@')) return trimmed;

  // @command lines — return verbatim
  if (trimmed.startsWith('@') && !trimmed.startsWith('@@')) return trimmed;

  // &ATTR OBJECT=BODY
  if (trimmed.startsWith('&')) {
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return trimmed;

    const header = trimmed.slice(0, eqIdx + 1);
    const body   = trimmed.slice(eqIdx + 1);

    if (!body.trim()) return trimmed;

    const expanded = expandBody(body, INDENT);

    // Keep single-line only if the whole line fits within LINE_MAX.
    // If the combined header+body would exceed LINE_MAX, always split.
    if (!expanded.includes('\n') && trimmed.length <= LINE_MAX) return trimmed;

    return header + '\n' + expanded;
  }

  return trimmed;
}

// Expand a full file.
function expandFile(content: string): string {
  const lines = content.split('\n');
  const out: string[] = [];
  let prevWasAt = false; // were we just in a @@ block?

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line) continue;

    const trimmed = line.trim();
    const isAtComment = trimmed.startsWith('@@');
    const isAtCommand = trimmed.startsWith('@') && !isAtComment;
    const isAttr      = trimmed.startsWith('&');

    // Blank line before new blocks (but not between consecutive @@ lines)
    if (out.length > 0) {
      const prevLine = out[out.length - 1];
      const prevIsBlank = prevLine === '';

      if (!prevIsBlank) {
        if (!isAtComment || !prevWasAt) {
          // Insert blank line before non-@@ blocks, or before first @@ in a run
          out.push('');
        }
      }
    }

    out.push(expandLine(line));
    prevWasAt = isAtComment;
  }

  return out.join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n') + '\n';
}

// ---------------------------------------------------------------------------
// COMPRESS: convert pretty .mush → single-line installer
// ---------------------------------------------------------------------------
function compressFile(content: string): string {
  const lines = content.split('\n');
  const out: string[] = [];

  // Step 1: strip // line comments only. Preserve @@ lines verbatim.
  //
  // NOTE: Do NOT strip /* */ block comments. The sequence /* appears in MUSH
  // glob patterns like strmatch(%1,*/*) — treating it as a block comment
  // delimiter would silently consume attribute bodies.
  let stripped = content
    .replace(/^\s*\/\/.*$/gm, '');     // line comments only

  const strippedLines = stripped.split('\n');

  // Step 2: join continuation lines (indented lines append to previous command)
  const joined: string[] = [];
  let acc = '';

  for (const raw of strippedLines) {
    const line = raw.trimEnd();
    if (!line) continue; // skip blank lines

    if (/^[&@#]/.test(line)) {
      // New command/attribute — flush accumulator
      if (acc) joined.push(acc);
      acc = line;
    } else if (/^\s/.test(line)) {
      // Continuation line — append directly (MUSH code joins without space)
      acc += line.trimStart();
    } else {
      // Non-indented, non-command — could be a bare value or continuation
      if (acc) acc += line.trimStart();
      else acc = line;
    }
  }
  if (acc) joined.push(acc);

  // Step 3: normalize each compressed line
  const normalized = joined.map(line =>
    line
      .replace(/\s{2,}/g, ' ')          // collapse multiple spaces
      .replace(/\]\s+\[/g, '][')         // remove spaces between ][
      .replace(/\s+%([rst])\s+/gi, '%$1') // tighten %r %s %t
      .trim()
  ).filter(Boolean);

  return normalized.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// File I/O helpers
// ---------------------------------------------------------------------------
function findProjectSrcFiles(): string[] {
  const srcDir = path.join(process.cwd(), 'src');
  if (!fs.existsSync(srcDir)) {
    console.error('No src/ directory found in current working directory.');
    process.exit(1);
  }
  return fs.readdirSync(srcDir)
    .filter(f => f.endsWith('.mush'))
    .map(f => path.join(srcDir, f));
}

function distPathFor(srcPath: string): string {
  const base = path.basename(srcPath, '.mush');
  return path.join(path.dirname(srcPath), '..', 'dist', base + '.installer.txt');
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------
const [,, command, ...args] = process.argv;

if (!command || !['expand', 'compress', 'help'].includes(command)) {
  console.log('Usage: mush-format <expand|compress> [files...]');
  console.log('');
  console.log('  expand   Convert compressed installer lines to pretty multi-line .mush');
  console.log('  compress Convert pretty .mush source to single-line installer .txt');
  console.log('');
  console.log('When no files are given, operates on all src/*.mush in the current project.');
  process.exit(0);
}

if (command === 'help') {
  console.log('mush-format — RhostMUSH softcode formatter');
  console.log('');
  console.log('  expand   src/*.mush (or given files) → pretty multi-line');
  console.log('  compress src/*.mush → dist/*.installer.txt single-line');
  process.exit(0);
}

const targets = args.length > 0 ? args : findProjectSrcFiles();

console.log(`mush-format ${command} — ${targets.length} file(s)\n`);

for (const target of targets) {
  const abs = path.resolve(target);

  if (!fs.existsSync(abs)) {
    console.error(`  ✗ not found: ${abs}`);
    continue;
  }

  const src = fs.readFileSync(abs, 'utf-8');
  const linesBefore = src.split('\n').length;

  if (command === 'expand') {
    // Normalize to single-line first so expand always starts from canonical compressed form.
    // This handles re-expanding already-pretty files without stripping indentation.
    const canonical = compressFile(src);
    const result = expandFile(canonical);
    const linesAfter = result.split('\n').length;
    fs.writeFileSync(abs, result, 'utf-8');
    const rel = path.relative(process.cwd(), abs);
    const attrs = canonical.split('\n').filter(l => l.trimStart().startsWith('&')).length;
    console.log(`  ✓ ${rel}  ${attrs} attrs  ${linesBefore}→${linesAfter} lines`);

  } else if (command === 'compress') {
    const result = compressFile(src);
    const dest = distPathFor(abs);
    const distDir = path.dirname(dest);
    if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(dest, result, 'utf-8');
    const linesAfter = result.split('\n').length;
    const relSrc  = path.relative(process.cwd(), abs);
    const relDest = path.relative(process.cwd(), dest);
    console.log(`  ✓ ${relSrc} → ${relDest}  ${linesBefore}→${linesAfter} lines`);
  }
}

console.log('\nDone.');
if (command === 'expand') {
  console.log('⚠ Expanded output is best-effort. Review before editing.');
  console.log('⚠ Run mush-lint after any compress step.');
}
