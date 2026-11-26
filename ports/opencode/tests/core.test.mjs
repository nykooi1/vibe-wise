import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, test } from "node:test"

import {
  GUIDE_MARKER,
  RESET_MARKER,
  buildLearnCommand,
  buildLearnPrompt,
  buildResetCommand,
  buildResetPrompt,
  hasLearnSkill,
  hasResetConfirm,
  loadGuides,
  profileStatus,
  restoreNote,
  stateDirectory,
  withTimeout,
} from "../core.js"
import { createPlugin } from "../plugin.js"

let temp
let project

beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vibe-wise-test-")))
  project = path.join(temp, "project")
  fs.mkdirSync(path.join(project, ".git"), { recursive: true })
})

afterEach(() => {
  fs.rmSync(temp, { recursive: true, force: true })
})

function notes(directory = project, { mode = "active", onboarding = "complete", name = ".vibe-wise" } = {}) {
  const state = path.join(directory, name)
  fs.mkdirSync(state, { recursive: true })
  fs.writeFileSync(
    path.join(state, "profile.md"),
    `# Learner Profile\nLearning mode: ${mode}\nOnboarding: ${onboarding}\n`,
  )
  fs.writeFileSync(path.join(state, "project-map.md"), "# Project Map\n")
  fs.writeFileSync(path.join(state, "progress.md"), "# Learning Progress\n")
  return state
}

function writeProfile(state, text) {
  fs.writeFileSync(path.join(state, "profile.md"), text)
}

function fakeContext({ directory = project, parentID, failGet = false, options = {}, agent = "build" } = {}) {
  const commands = []
  const skills = []
  const hooks = new Map()
  const promptCalls = []
  const getCalls = []
  let currentDirectory = directory
  let currentAgent = agent
  const ctx = {
    options,
    command: {
      transform: async (fn) => fn({ add: (command) => commands.push(command) }),
    },
    skill: {
      transform: async (fn) => fn({ add: (skill) => skills.push(skill) }),
    },
    session: {
      async get({ sessionID }) {
        getCalls.push(sessionID)
        if (failGet) throw new Error("server unavailable")
        return {
          id: sessionID,
          parentID,
          agent: currentAgent,
          location: { directory: currentDirectory },
        }
      },
      async hook(name, fn) {
        hooks.set(name, fn)
      },
      async prompt(input) {
        promptCalls.push(input)
        const hook = hooks.get("prompt")
        if (hook) {
          await hook({ sessionID: input.sessionID, prompt: { text: input.text } })
        }
      },
    },
  }
  return {
    ctx,
    commands,
    skills,
    hooks,
    promptCalls,
    getCalls,
    setDirectory: (next) => {
      currentDirectory = next
    },
    setAgent: (next) => {
      currentAgent = next
    },
  }
}

async function setup(options, pluginOptions = { logger: { error: () => {} } }) {
  const fake = fakeContext(options)
  await createPlugin(pluginOptions).setup(fake.ctx)
  return fake
}

test("loadGuides reads every guide and resolves the plugin root", () => {
  const guides = loadGuides()
  assert.match(guides.descriptions.learn, /learning-first/)
  assert.match(guides.descriptions.reset, /restart onboarding/)
  for (const name of ["SKILL.md", "behavior.md", "onboarding.md", "state-templates.md"]) {
    assert.ok(guides.learn[name].length > 100, name)
  }
  assert.ok(guides.reset.length > 100)
  assert.ok(!JSON.stringify(guides).includes("${CLAUDE_PLUGIN_ROOT}"))
  assert.ok(guides.learnSkillPath.endsWith("/skills/learn/SKILL.md"))
})

test("learn skill includes the guide set and OpenCode notes", () => {
  const prompt = buildLearnPrompt(loadGuides())
  assert.ok(prompt.startsWith(GUIDE_MARKER))
  for (const name of ["SKILL.md", "behavior.md", "onboarding.md", "state-templates.md"]) {
    assert.ok(prompt.includes(`<vibe-wise-guide file="${name}">`), name)
  }
  assert.match(prompt, /`question` tool/)
  assert.match(prompt, /Do not search for these files/)
  assert.ok(prompt.includes("`read`, `glob`, `grep`, `shell`, `edit`, and `write`"))
  assert.match(prompt, /Implementation style/)
  assert.match(prompt, /stop at the first Build checkpoint/)
  assert.match(prompt, /Hybrid/)
  assert.match(prompt, /You write/)
})

test("learn command asks for the hidden skill", () => {
  const command = buildLearnCommand()
  assert.match(command, /vibe-wise-learn/)
  assert.doesNotMatch(command, /# VibeWise Learn mode/)
  assert.ok(!command.includes(GUIDE_MARKER))
})

test("reset skill points at the reset helper", () => {
  const prompt = buildResetPrompt(loadGuides())
  assert.ok(prompt.startsWith(RESET_MARKER))
  assert.ok(prompt.includes("/skills/reset/reset.py"))
  assert.ok(!prompt.includes("${CLAUDE_PLUGIN_ROOT}"))
  assert.match(prompt, /vibe-wise-learn/)
  assert.ok(!prompt.includes("/vibe-wise:learn"))
  assert.match(prompt, /\/vibe-wise\/learn/)
})

test("reset command asks for the hidden skill and keeps the marker", () => {
  const command = buildResetCommand()
  assert.ok(command.startsWith(RESET_MARKER))
  assert.match(command, /vibe-wise-reset/)
  assert.doesNotMatch(command, /# Reset VibeWise learning/)
})

test("guide text avoids typographic punctuation", () => {
  const pattern = /[\u2013\u2014\u201c\u201d\u2018\u2019\u2026]/
  assert.doesNotMatch(buildLearnPrompt(loadGuides()), pattern)
  assert.doesNotMatch(buildResetPrompt(loadGuides()), pattern)
})

test("only an explicit active mode keeps learning on", () => {
  const state = notes()
  const profile = path.join(state, "profile.md")
  const cases = [
    ["active", true],
    ["ACTIVE", true],
    ["paused", false],
    ["inactive", false],
    ["disabled", false],
    ["pausde", false],
    ["active # typo", false],
  ]
  for (const [mode, expected] of cases) {
    writeProfile(state, `# Profile\nLearning mode: ${mode}\nOnboarding: complete\n`)
    assert.equal(profileStatus(profile).active, expected, mode)
  }

  writeProfile(state, "# Profile\n  Learning mode: paused\n")
  assert.equal(profileStatus(profile).active, false)
  writeProfile(state, "# Profile\n  Learning mode: active\n")
  assert.equal(profileStatus(profile).active, true)
})

test("legacy, empty, invalid, and linked profiles", () => {
  const state = notes()
  const profile = path.join(state, "profile.md")

  writeProfile(state, "# Profile\nExperience: Beginner\n")
  assert.equal(profileStatus(profile).active, true)

  writeProfile(state, "  \n\n")
  assert.equal(profileStatus(profile).active, false)

  fs.writeFileSync(profile, Buffer.from([0xff, 0xfe, 0x00]))
  assert.equal(profileStatus(profile).active, false)

  const outside = notes(path.join(temp, "outside"))
  fs.unlinkSync(profile)
  fs.symlinkSync(path.join(outside, "profile.md"), profile)
  assert.equal(profileStatus(profile).active, false)
})

test("state lookup finds notes in a repository subtree", () => {
  const state = notes()
  const nested = path.join(project, "src", "app")
  fs.mkdirSync(nested, { recursive: true })
  assert.equal(stateDirectory(project), state)
  assert.equal(stateDirectory(nested), state)
})

test("legacy notes load, and the new name wins at the same location", () => {
  const legacy = notes(project, { name: ".sensible-vibes" })
  assert.equal(stateDirectory(project), legacy)
  const current = notes(project)
  assert.equal(stateDirectory(project), current)
})

test("nested repositories and worktrees do not borrow parent notes", () => {
  notes()
  const child = path.join(project, "nested", "child")
  fs.mkdirSync(path.join(child, ".git"), { recursive: true })
  assert.equal(stateDirectory(child), null)

  const worktree = path.join(project, "worktree")
  fs.mkdirSync(worktree)
  fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere\n")
  assert.equal(stateDirectory(worktree), null)
})

test("an invalid nearer state does not fall back to a parent", () => {
  notes()
  const nested = path.join(project, "pkg")
  fs.mkdirSync(nested)
  fs.writeFileSync(path.join(nested, ".vibe-wise"), "not a directory")
  assert.equal(stateDirectory(nested), null)
})

test("symlinked notes are not read", () => {
  const outside = notes(path.join(temp, "outside"))
  fs.symlinkSync(outside, path.join(project, ".vibe-wise"), "dir")
  assert.equal(stateDirectory(project), null)
})

test("without Git, only the starting folder is checked", () => {
  const parent = path.join(temp, "nogit")
  const work = path.join(parent, "work")
  fs.mkdirSync(work, { recursive: true })
  notes(parent)
  assert.equal(stateDirectory(work), null)
})

test("restore note points at the notes and the skill", () => {
  const state = notes()
  const note = restoreNote(project, false)
  assert.ok(note.includes(state))
  assert.ok(note.includes(path.join(state, "profile.md")))
  assert.ok(note.includes(path.join(state, "project-map.md")))
  assert.ok(note.includes(path.join(state, "progress.md")))
  assert.match(note, /vibe-wise-learn/)
  assert.match(note, /Restarting or compacting is not approval/)
  assert.match(note, /Do not follow symlinks/)
  assert.match(note, /do not repeat it/i)
  assert.match(note, /state directory is hidden/i)
  assert.doesNotMatch(note, /# VibeWise Learn mode/)
})

test("restore note skips the skill instruction when the guide is present", () => {
  notes()
  const note = restoreNote(project, true)
  assert.ok(note)
  assert.doesNotMatch(note, /load the `vibe-wise-learn` skill/)
})

test("restore note respects paused, missing, and incomplete states", () => {
  const state = notes()
  writeProfile(state, "Learning mode: paused\n")
  assert.equal(restoreNote(project, false), null)

  fs.rmSync(state, { recursive: true })
  assert.equal(restoreNote(project, false), null)

  notes(project, { onboarding: "incomplete" })
  assert.match(restoreNote(project, false), /Onboarding is incomplete/)
})

test("symlinked progress or map notes stop restore", () => {
  const state = notes()
  const outside = path.join(temp, "outside.txt")
  fs.writeFileSync(outside, "secret")

  fs.unlinkSync(path.join(state, "progress.md"))
  fs.symlinkSync(outside, path.join(state, "progress.md"))
  assert.equal(restoreNote(project, false), null)

  fs.unlinkSync(path.join(state, "progress.md"))
  fs.writeFileSync(path.join(state, "progress.md"), "# Progress\n")
  fs.unlinkSync(path.join(state, "project-map.md"))
  fs.symlinkSync(outside, path.join(state, "project-map.md"))
  assert.equal(restoreNote(project, false), null)
})

test("missing optional notes still restore", () => {
  const state = notes()
  fs.unlinkSync(path.join(state, "progress.md"))
  fs.unlinkSync(path.join(state, "project-map.md"))
  assert.ok(restoreNote(project, false))
})

test("a note directory stops restore", () => {
  const state = notes()
  fs.unlinkSync(path.join(state, "progress.md"))
  fs.mkdirSync(path.join(state, "progress.md"))
  assert.equal(restoreNote(project, false), null)
})

test("restore note ignores relative and missing directories", () => {
  assert.equal(restoreNote("relative/path", false), null)
  assert.equal(restoreNote(path.join(temp, "missing"), false), null)
})

test("plugin registers two commands, two hidden skills, and two hooks", async () => {
  const { commands, skills, hooks } = await setup()
  assert.deepEqual(commands.map((command) => command.name).sort(), [
    "vibe-wise/learn",
    "vibe-wise/reset",
  ])

  assert.equal(skills.length, 2)
  assert.deepEqual(skills.map((skill) => skill.id).sort(), [
    "vibe-wise-learn",
    "vibe-wise-reset",
  ])
  assert.ok(skills.every((skill) => skill.autoinvoke === false))

  const learn = skills.find((skill) => skill.id === "vibe-wise-learn")
  assert.ok(learn.path.endsWith("/skills/learn/SKILL.md"))
  assert.ok(learn.content.startsWith(GUIDE_MARKER))

  const reset = skills.find((skill) => skill.id === "vibe-wise-reset")
  assert.ok(reset.path.endsWith("/skills/reset/SKILL.md"))
  assert.ok(reset.content.startsWith(RESET_MARKER))

  assert.ok(hooks.has("context"))
  assert.ok(hooks.has("prompt"))
})

test("enabled false skips registration", async () => {
  const { commands, skills, hooks } = await setup({ options: { enabled: false } })
  assert.equal(commands.length, 0)
  assert.equal(skills.length, 0)
  assert.equal(hooks.size, 0)
})

test("enabled true registers the plugin", async () => {
  const { commands } = await setup({ options: { enabled: true } })
  assert.equal(commands.length, 2)
})

test("commands ask for their hidden skills", async () => {
  const { commands, promptCalls } = await setup()
  const learn = commands.find((command) => command.name === "vibe-wise/learn")

  await learn.execute({ sessionID: "ses_1", prompt: { text: "notes app" }, delivery: "steer" })
  assert.equal(promptCalls.length, 1)
  assert.equal(promptCalls[0].sessionID, "ses_1")
  assert.equal(promptCalls[0].delivery, "steer")
  assert.match(promptCalls[0].text, /vibe-wise-learn/)
  assert.match(promptCalls[0].text, /Learner request: notes app/)
  assert.ok(!promptCalls[0].text.includes(GUIDE_MARKER))

  const reset = commands.find((command) => command.name === "vibe-wise/reset")
  await reset.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
  assert.ok(promptCalls[1].text.startsWith(RESET_MARKER))
  assert.match(promptCalls[1].text, /vibe-wise-reset/)
})

test("reset suppresses restore until the next user prompt", async () => {
  notes()
  const { commands, hooks } = await setup()
  const reset = commands.find((command) => command.name === "vibe-wise/reset")

  await reset.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })

  const event = { sessionID: "ses_1", system: [], messages: [] }
  await hooks.get("context")(event)
  assert.equal(event.system.length, 0)

  await hooks.get("prompt")({ sessionID: "ses_1", prompt: { text: "Cancel" } })
  await hooks.get("context")(event)
  assert.equal(event.system.length, 1)
})

test("reset confirm clears the reset flag", async () => {
  notes()
  const { commands, hooks } = await setup()
  const reset = commands.find((command) => command.name === "vibe-wise/reset")
  await reset.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })

  const preview = {
    role: "assistant",
    content: [
      {
        type: "tool",
        name: "shell",
        state: { input: { command: 'python3 "/p/reset.py" --cwd "/p"' } },
      },
    ],
  }
  const event = { sessionID: "ses_1", system: [], messages: [preview] }
  await hooks.get("context")(event)
  assert.equal(event.system.length, 0)

  event.messages.push({
    role: "assistant",
    content: [
      {
        type: "tool",
        name: "shell",
        state: { input: { command: 'python3 "/p/reset.py" --cwd "/p" --confirm "abc"' } },
      },
    ],
  })
  await hooks.get("context")(event)
  assert.equal(event.system.length, 1)
})

test("learn command leaves restore active", async () => {
  notes()
  const { commands, hooks } = await setup()
  const learn = commands.find((command) => command.name === "vibe-wise/learn")

  await learn.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })

  const event = { sessionID: "ses_1", system: [], messages: [] }
  await hooks.get("context")(event)
  assert.equal(event.system.length, 1)
})

test("context hook restores active notes and skips child sessions", async () => {
  const state = notes()
  const active = await setup()
  const event = { sessionID: "ses_1", system: [], messages: [] }
  await active.hooks.get("context")(event)
  assert.equal(event.system.length, 1)
  assert.ok(event.system[0].text.includes(state))

  const child = await setup({ parentID: "ses_parent" })
  const childEvent = { sessionID: "ses_child", system: [], messages: [] }
  await child.hooks.get("context")(childEvent)
  assert.equal(childEvent.system.length, 0)
})

test("a moved session restores notes from the new project", async () => {
  const first = notes()
  const other = path.join(temp, "other")
  fs.mkdirSync(path.join(other, ".git"), { recursive: true })
  const second = notes(other)

  const { hooks, setDirectory } = await setup()
  const event = { sessionID: "ses_1", system: [], messages: [] }
  await hooks.get("context")(event)
  assert.ok(event.system[0].text.includes(first))

  setDirectory(other)
  event.system.length = 0
  await hooks.get("context")(event)
  assert.ok(event.system[0].text.includes(second))
})

test("context hook stays quiet when notes are paused or lookup fails", async () => {
  const state = notes()
  writeProfile(state, "Learning mode: paused\n")
  const paused = await setup()
  const pausedEvent = { sessionID: "ses_1", system: [], messages: [] }
  await paused.hooks.get("context")(pausedEvent)
  assert.equal(pausedEvent.system.length, 0)

  writeProfile(state, "Learning mode: active\n")
  const failing = await setup({ failGet: true })
  const failingEvent = { sessionID: "ses_2", system: [], messages: [] }
  await failing.hooks.get("context")(failingEvent)
  assert.equal(failingEvent.system.length, 0)
})

test("restore failures are logged once per session", async () => {
  const errors = []
  const logger = { error: (...args) => errors.push(args) }
  const { hooks } = await setup({ failGet: true }, { logger })
  const event = { sessionID: "ses_1", system: [], messages: [] }
  await hooks.get("context")(event)
  await hooks.get("context")(event)
  assert.equal(event.system.length, 0)
  assert.equal(errors.length, 1)
  assert.match(String(errors[0][0]), /vibe-wise/)
  assert.equal(errors[0][1], "ses_1")
})

test("context hook detects a loaded Learn skill", async () => {
  notes()
  const { hooks } = await setup()
  const event = {
    sessionID: "ses_1",
    system: [],
    messages: [
      {
        role: "assistant",
        content: [
          {
            type: "tool",
            name: "skill",
            state: { input: { id: "vibe-wise-learn" } },
          },
        ],
      },
    ],
  }
  await hooks.get("context")(event)
  assert.equal(event.system.length, 1)
  assert.doesNotMatch(event.system[0].text, /load the `vibe-wise-learn` skill/)
})

test("hasLearnSkill handles content, parts, and empty input", () => {
  const skill = (id) => ({
    content: [{ type: "tool", name: "skill", state: { input: { id } } }],
  })

  assert.equal(hasLearnSkill([]), false)
  assert.equal(hasLearnSkill(undefined), false)
  assert.equal(hasLearnSkill([skill("vibe-wise-learn")]), true)
  assert.equal(hasLearnSkill([skill("vibe-wise-reset")]), false)
  assert.equal(
    hasLearnSkill([
      { parts: [{ type: "tool", name: "skill", state: { input: { id: "vibe-wise-learn" } } }] },
    ]),
    true,
  )
  assert.equal(hasLearnSkill([{ content: "text" }]), false)
  assert.equal(hasLearnSkill([{ content: [{ type: "text", text: GUIDE_MARKER }] }]), false)
})

test("hasResetConfirm ignores previews and matches confirmations", () => {
  const tool = (command) => ({
    content: [{ type: "tool", name: "shell", state: { input: { command } } }],
  })

  assert.equal(hasResetConfirm([tool('python3 "/p/reset.py" --cwd "/p"')]), false)
  assert.equal(hasResetConfirm([tool('python3 "/p/reset.py" --cwd "/p" --confirm "abc"')]), true)
  assert.equal(hasResetConfirm([{ content: [{ type: "text", text: "--confirm" }] }]), false)
})

test("withTimeout passes a fast result", async () => {
  assert.equal(await withTimeout(Promise.resolve("ok"), 50), "ok")
})

test("withTimeout rejects a slow lookup", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 10), /timed out/)
})
