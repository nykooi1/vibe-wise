import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { stateDirectory } from "../core.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const REPO_ROOT = path.resolve(ROOT, "..", "..")
const HOOKS = path.join(REPO_ROOT, "hooks")

function pythonAvailable() {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

function pythonStates(paths) {
  const script = [
    "import json, sys",
    "from pathlib import Path",
    "sys.dont_write_bytecode = True",
    "sys.path.insert(0, sys.argv[1])",
    "import session_start",
    "out = []",
    "for raw in sys.argv[2:]:",
    "    state = session_start.state_directory(Path(raw))",
    "    out.append(None if state is None else str(state))",
    "print(json.dumps(out))",
  ].join("\n")

  const output = execFileSync("python3", ["-c", script, HOOKS, ...paths], {
    encoding: "utf8",
  })
  return JSON.parse(output.trim())
}

function notes(directory, name = ".vibe-wise") {
  const state = path.join(directory, name)
  fs.mkdirSync(state, { recursive: true })
  return state
}

function repository(directory) {
  fs.mkdirSync(path.join(directory, ".git"), { recursive: true })
}

function buildCases(temp) {
  const cases = []

  const root = path.join(temp, "root")
  repository(root)
  const rootState = notes(root)
  cases.push({ name: "root", cwd: root, expected: rootState })

  const nested = path.join(root, "src", "app")
  fs.mkdirSync(nested, { recursive: true })
  cases.push({ name: "nested", cwd: nested, expected: rootState })

  const legacy = path.join(temp, "legacy")
  repository(legacy)
  const legacyState = notes(legacy, ".sensible-vibes")
  cases.push({ name: "legacy", cwd: legacy, expected: legacyState })

  const both = path.join(temp, "both")
  repository(both)
  notes(both, ".sensible-vibes")
  const bothState = notes(both)
  cases.push({ name: "both names", cwd: both, expected: bothState })

  const parent = path.join(temp, "parent")
  repository(parent)
  notes(parent)
  const child = path.join(parent, "nested", "child")
  repository(child)
  cases.push({ name: "nested repository", cwd: child, expected: null })

  const work = path.join(temp, "work")
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(path.join(work, ".git"), "gitdir: elsewhere\n")
  cases.push({ name: "worktree", cwd: work, expected: null })

  const invalid = path.join(temp, "invalid")
  repository(invalid)
  notes(invalid)
  const invalidChild = path.join(invalid, "pkg")
  fs.mkdirSync(invalidChild, { recursive: true })
  fs.writeFileSync(path.join(invalidChild, ".vibe-wise"), "not a directory")
  cases.push({ name: "invalid nearer state", cwd: invalidChild, expected: null })

  const sym = path.join(temp, "sym")
  repository(sym)
  const outside = notes(path.join(temp, "outside"))
  try {
    fs.symlinkSync(outside, path.join(sym, ".vibe-wise"), "dir")
    cases.push({ name: "symlinked state", cwd: sym, expected: null })
  } catch {
    // Symlinks are unavailable on this platform.
  }

  const noGit = path.join(temp, "nogit")
  fs.mkdirSync(noGit, { recursive: true })
  notes(noGit)
  const noGitChild = path.join(noGit, "work")
  fs.mkdirSync(noGitChild, { recursive: true })
  cases.push({ name: "no git", cwd: noGitChild, expected: null })

  const empty = path.join(temp, "empty")
  repository(empty)
  cases.push({ name: "no notes", cwd: empty, expected: null })

  return cases
}

test("JS and Python state lookup agree", (t) => {
  if (!pythonAvailable()) {
    t.skip("python3 unavailable")
    return
  }

  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vibe-wise-parity-")))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))

  const cases = buildCases(temp)
  const python = pythonStates(cases.map((entry) => entry.cwd))

  cases.forEach((entry, index) => {
    assert.equal(stateDirectory(entry.cwd), entry.expected, `js ${entry.name}`)
    assert.equal(python[index], entry.expected, `python ${entry.name}`)
  })
})
