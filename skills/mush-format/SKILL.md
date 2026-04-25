---
name: mush-format
description: "Format and compress RhostMUSH softcode. Expands compressed .txt installers to human-readable .mush source, and compresses pretty .mush source to single-line .txt installers. The compress direction (pretty → minified) is the primary workflow."
effort: medium
user-invocable: true
date_added: "2026-03-29"
---

# mush-format

Converts MUSH softcode between two representations:

| Direction | Command | Input | Output |
|-----------|---------|-------|--------|
| **Compress** (build step) | `/mush-format compress` | `src/*.mush` (pretty) | `dist/*.installer.txt` (minified) |
| **Expand** (edit step) | `/mush-format expand` | `dist/*.installer.txt` (minified) | `src/*.mush` (pretty) |

**The compress direction is mandatory before every package step.**
**The expand direction is used when you need to edit a .mush file that is currently single-line.**

## Baked-in formatter tool

A canonical implementation lives at `~/.claude/skills/mush-format/bin/mush-format.ts`.
**Always use this script** — it is the authoritative implementation of the compress/expand algorithms. Never hand-implement the algorithm in a session.

```bash
# Expand all src/*.mush in current project (run from project root)
npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts expand

# Expand a specific file
npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts expand src/stat.mush

# Compress all src/*.mush → dist/*.installer.txt
npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts compress

# Compress a specific file
npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts compress src/stat.mush
```

The script requires `ts-node` (already in devDependencies of most MUSH projects).
If `npx ts-node` fails, run: `npm install -g ts-node typescript`

---

## File conventions

| File type | Format | Purpose |
|-----------|--------|---------|
| `src/*.mush` | Pretty (multi-line, indented) | Source of truth — human-editable |
| `dist/*.installer.txt` | Compressed (one attribute per line) | Installer — machine-readable, paste into MUSH client |

**Rule:** Never hand-edit a `dist/*.installer.txt` file. Always edit `src/*.mush` then compress.
**Rule:** After any compress, run `/mush-lint` before packaging.

---

## Pretty format rules (src/*.mush)

### Line starters
A line beginning with `&`, `@`, or `@@` starts a new attribute or command block.
An indented line (leading space or tab) is a continuation of the previous block.

```
@@ This is a MUSH comment — kept in installer output
// This is a source comment — stripped during compress
/* This is a block comment — stripped during compress */

&F.MY.UDF #cor_stat=
  [if(not(%0),
    #-1 MISSING ARG,
    [setq(0,pmatch(%0))]
    [if(not(isdbref(%q0)),
      #-1 INVALID PLAYER,
      do-the-thing
    )]
  )]
```

### Separator lines
A line containing only `-` is a visual separator — becomes a blank line in expanded form, removed in compressed form.

```
-

&NEXT.ATTR #obj=...
```

### Include / defines
Use `@@` comment blocks for section headers. No `#include` or `#def` macros — City of Roses uses flat files.

### Spacing rules (pretty form)
- Indent continuation lines with 2 spaces
- One blank line between attribute blocks
- `][` may be written as `] [` in pretty form — compress collapses it
- `%r`, `%t`, `%b` may have spaces around them in pretty form — compress collapses them
- Long `case()` and `if()` chains should be broken at logical boundaries

---

## Compressed format rules (dist/*.installer.txt)

- **One attribute per line.** `&ATTR OBJECT=value` with no line breaks.
- **No `//` or `/* */` comments.** Only `@@` comments survive.
- **Collapsed whitespace.** All multi-space runs become one space.
- **`][` without spaces.** `] [` → `][`.
- **`%r`/`%t`/`%b` tightened.** ` %r ` → `%r`, etc.
- **Max line length:** RhostMUSH truncates at ~8000 chars. If an attribute body exceeds this, split using the `@wait 0=` continuation pattern (rare — only for very large UDFs).

---

## Compress algorithm

When compressing `src/file.mush` → `dist/file.installer.txt`:

### Step 1 — Strip source comments
Remove `//` line comments only. Preserve `@@` lines verbatim.

**Do NOT strip `/* */` block comments.** MUSH glob patterns like `strmatch(%1,*/*),` contain `/*` and `*/` sequences that would be misidentified as block comment delimiters, silently consuming attribute bodies. Only use `//` for source-only comments in `.mush` files.

### Step 2 — Join continuation lines
For each line:
- If it starts with `&`, `@`, or `@@` → it is a new block. Flush the previous accumulated block to output.
- If it starts with whitespace → strip the leading whitespace and append to the current accumulator (no separator — MUSH code joins directly without space unless the line already starts with a space-requiring char like `[`).

### Step 3 — Normalize whitespace
On each accumulated block:
1. Replace runs of 2+ spaces with a single space.
2. Replace `] [` with `][`.
3. Trim ` %r `, ` %t `, ` %b ` → `%r`, `%t`, `%b` (only when surrounded by spaces — never inside function calls).
4. Strip leading and trailing whitespace from the line.

### Step 4 — Output
Write one block per line. Blank output lines (from `-` separators) are dropped.

---

## Expand algorithm

When expanding `dist/file.installer.txt` → `src/file.mush`:

Expansion is best-effort — we cannot perfectly recover original indentation, but we can produce readable multi-line code. Apply these rules to each compressed line:

### Step 1 — Identify line type
- Lines starting with `@@` → output verbatim, add blank line after.
- Lines starting with `&` → attribute definition. Split at `=` (first `=` only). Output as:
  ```
  &ATTR OBJECT=
    <expanded-body>
  ```
- Lines starting with `@` but not `@@` → MUSH command. Output verbatim (these are usually short: `@create`, `@set`, `@lock`).

### Step 2 — Expand attribute bodies (GMCCG recursive style)

For the body portion of `&ATTR OBJECT=<body>`, call `expandBody(body, '  ')`.

**`expandBody(body, baseIndent)`** — three-phase recursive expander:

1. **Compact phase** — if `(baseIndent + body).length ≤ 78`, return `baseIndent + body` unchanged.
2. **Segment split** — call `splitSegs(body)`. If it returns >1 segment, expand each recursively with `expandBody(seg, baseIndent)` and join with newlines.
3. **Function expand** — call `expandExpr(body, baseIndent)`.

**`splitSegs(s)`** — splits at unambiguous structural boundaries (bracket depth 0 only):
- `][` adjacency: after a `]` that brings bracket depth to 0, if the next char is `[`, flush the segment.
- `;` at bracket depth 0 and paren depth 0.
- Tracks `[` depth and `(` depth separately. Never splits inside nested brackets.

**`splitArgs(s)`** — splits at top-level commas (bracket depth 0 AND paren depth 0 simultaneously). Used to split a function's argument list.

**`expandExpr(expr, indent)`** — expands a single expression that is known to exceed 78 chars. Handles both `[func(args)]` and bare `func(args)` forms:

1. Locate the opening `(` of the outermost function:
   - For `[func(args)]` form: find `(` at bracket depth 1.
   - For bare `func(args)` form: find `(` at bracket depth 0.
2. Find the matching `)`. If none found (RhostMUSH allows `[func(args]` without closing `)`), treat `endBracket` as the implicit close — this is valid RhostMUSH syntax.
3. Call `splitArgs(argsStr)`. If ≤1 arg, return the expression unchanged.
4. Format as GMCCG style:
   - Try placing `openPart + firstArg,` on one line. If it fits (≤78 chars), do it.
   - Otherwise put `openPart` alone on its own line, then expand `firstArg` indented.
   - Each remaining arg on its own indented line, with trailing `,` appended to the last output line of that arg.
   - Closing `)]` (or `]` for implicit-close) on its own dedented line.
   - Any `rest` content after the closing bracket is expanded with `expandBody`.

**Indentation:** `INDENT = '  '` (2 spaces). Each nesting level adds one `INDENT`.

**Key invariant — compress roundtrip safety:** All indented continuation lines have their leading whitespace stripped during compress (the compress algorithm strips `line.trimStart()` before appending). This means any wrap point introduced by expand is lossless *except* for spaces at the beginning of a continuation line. Never break a literal text string mid-word — the space between words will be lost on compress.

**Irreducible lines:** Literal display strings, data attribute values, and chargen output blocks cannot be split. `expandBody` will return them as single long lines. This is expected and correct — these lines are best-effort output.

### Step 3 — Add section spacing
Insert a blank line between each attribute block.

---

## How to compress a project

When the user says "compress", "build", "package", or invokes `/mush-format compress`:

1. For each `src/*.mush` file:
   a. Read the file.
   b. Apply the compress algorithm above.
   c. Write the result to the corresponding `dist/*.installer.txt` file.
   d. Also update the combined `dist/<project>.installer.txt` (if one exists) by replacing the relevant PART section.

2. Run `/mush-lint` on the compressed output.

3. Report: N attributes compressed, M lines → M' lines, any warnings.

**Do not hand-write the compressed output.** Apply the algorithm mechanically. The test for correct compression is that the result is identical to what `/mush-lint` would produce with 0 errors.

---

## How to expand a project

When the user says "expand", "pretty format", "unformat", or invokes `/mush-format expand`:

1. The script **compresses the source file first** (normalizing to canonical single-line form), then expands. This means re-running expand on an already-pretty file is safe — it re-derives the pretty form from the canonical compressed representation.

2. For each file specified (or all `src/*.mush` in the project):
   a. Read the file.
   b. Run compress on it to get the canonical single-line form.
   c. Apply the expand algorithm to that canonical form.
   d. Write the expanded output back to the same file.
   e. Warn: "Expanded output is best-effort. Review for correctness before editing."

3. Report: N attributes expanded, before→after line counts.

**After expansion, always verify the result with `/mush-lint` before editing.**

### Recovering from corrupted src files

If `src/*.mush` was corrupted by a previous bad expansion (e.g., spaces lost from literal strings like `notinchargen` instead of `not in chargen`), the compress-first step will preserve the corruption. To recover clean src:

```bash
# Copy the authoritative dist file over the src file, then expand
cp dist/city-of-roses-stat.installer.txt src/stat.mush
npx ts-node ~/.claude/skills/mush-format/bin/mush-format.ts expand src/stat.mush
```

The authoritative compressed form is always the `dist/*.installer.txt` file, not `src/*.mush`.

---

## Practical examples

### Pretty source (`src/stat.mush`)

```
@@ ---------------------------------------------------------------------------
@@ F.CANWRITE(<player>)
@@ Returns 1 if player may edit stats (status=unapproved or WIZARD).
@@ ---------------------------------------------------------------------------
&F.CANWRITE #cor_stat=
  [if(not(isdbref(%0)),
    0,
    [if(or(hasflag(%0,WIZARD),
           strmatch(default(%0/_COR_STATUS,unapproved),unapproved)),
      1,
      0
    )]
  )]

@@ ---------------------------------------------------------------------------
@@ CMD_STAT — +stat <name>=<value>
@@ ---------------------------------------------------------------------------
&CMD_STAT #cor_stat=$+stat *=*:
  @pemit %#=[ulocal(%!/F.CMD.SETSTAT,%#,%0,%1)]
```

### Compressed output (`dist/city-of-roses-stat.installer.txt`)

```
@@ ---------------------------------------------------------------------------
@@ F.CANWRITE(<player>)
@@ Returns 1 if player may edit stats (status=unapproved or WIZARD).
@@ ---------------------------------------------------------------------------
&F.CANWRITE #cor_stat=[if(not(isdbref(%0)),0,[if(or(hasflag(%0,WIZARD),strmatch(default(%0/_COR_STATUS,unapproved),unapproved)),1,0)])]

@@ ---------------------------------------------------------------------------
@@ CMD_STAT — +stat <name>=<value>
@@ ---------------------------------------------------------------------------
&CMD_STAT #cor_stat=$+stat *=*:@pemit %#=[ulocal(%!/F.CMD.SETSTAT,%#,%0,%1)]
```

---

## Integration with the build pipeline

`/mush-format compress` runs as part of `/mush-build` (phases 5–7, packaging).
`/mush-lint` always runs after compress.
`/mush-format expand` is an on-demand editing helper — it is NOT part of the build pipeline.

**Workflow for editing existing code:**
```
/mush-format expand src/stat.mush   → pretty-formats the .mush file
edit src/stat.mush
/mush-format compress src/stat.mush → recompresses to dist/*.installer.txt
/mush-lint
```

**Workflow for new code:**
Write directly in pretty format in `src/*.mush`, then:
```
/mush-format compress
/mush-lint
/mush-test
```
