import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const OPENCODE = process.env.OPENCODE_BIN || "opencode"
const START_TIMEOUT_MS = 15000
const PLUGIN_TIMEOUT_MS = 15000
const MODEL_TIMEOUT_MS = 60000

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function api(base, password, args) {
  return execFileSync(OPENCODE, ["api", "--server", base, ...args], {
    encoding: "utf8",
    env: { ...process.env, OPENCODE_PASSWORD: password },
  })
}

function readPassword(server) {
  return new Promise((resolve, reject) => {
    let buffer = ""
    const timer = setTimeout(() => {
      reject(new Error("timed out waiting for opencode serve"))
    }, START_TIMEOUT_MS)

    server.stdout.on("data", (chunk) => {
      buffer += chunk.toString()
      const match = buffer.match(/server password (\S+)/)
      if (!match) return
      clearTimeout(timer)
      resolve(match[1])
    })

    server.on("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`opencode serve exited with code ${code}`))
    })
  })
}

function modelRef() {
  const value = process.env.SMOKE_MODEL
  if (!value) return undefined
  const slash = value.indexOf("/")
  if (slash < 1) throw new Error("SMOKE_MODEL must be provider/model")
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

function parts(message) {
  if (Array.isArray(message?.content)) return message.content
  if (Array.isArray(message?.parts)) return message.parts
  return []
}

function loadedLearnSkill(messages) {
  for (const message of messages ?? []) {
    for (const part of parts(message)) {
      if (part?.type !== "tool" || part.name !== "skill") continue
      const id = (part.state?.input ?? part.input)?.id
      if (id === "vibe-wise-learn") return true
    }
  }
  return false
}

async function waitFor(base, password, route, predicate, timeout = PLUGIN_TIMEOUT_MS) {
  const deadline = Date.now() + timeout
  let lastError

  for (;;) {
    try {
      const data = JSON.parse(api(base, password, ["get", route])).data
      const result = predicate(data)
      if (result) return result
    } catch (error) {
      lastError = error
    }

    if (Date.now() > deadline) {
      const reason = lastError ? `: ${lastError.message}` : ""
      throw new Error(`timed out waiting for ${route}${reason}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

function makeProject(temp) {
  const project = path.join(temp, "project")
  fs.mkdirSync(path.join(project, ".vibe-wise"), { recursive: true })

  try {
    execFileSync("git", ["init", "-q"], { cwd: project })
  } catch {
    fs.mkdirSync(path.join(project, ".git"), { recursive: true })
  }

  fs.writeFileSync(
    path.join(project, ".vibe-wise", "profile.md"),
    "# Learner Profile\nLearning mode: active\nOnboarding: complete\n",
  )
  fs.writeFileSync(path.join(project, ".vibe-wise", "progress.md"), "# Learning Progress\n")
  fs.writeFileSync(path.join(project, ".vibe-wise", "project-map.md"), "# Project Map\n")
  return project
}

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vibe-wise-smoke-")))
  const project = makeProject(temp)
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  let server

  try {
    server = spawn(OPENCODE, ["serve", "--port", String(port)], {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const password = await readPassword(server)

    const session = JSON.parse(
      api(base, password, [
        "post",
        "/api/session",
        "-d",
        JSON.stringify({ model: modelRef() }),
      ]),
    ).data

    const commands = await waitFor(base, password, "/api/command", (data) =>
      data.some((command) => command.name === "vibe-wise/learn") &&
      data.some((command) => command.name === "vibe-wise/reset")
        ? data
        : undefined,
    )
    console.log(`smoke: commands ok (${commands.length})`)

    const skills = await waitFor(base, password, "/api/skill", (data) =>
      data.some((skill) => skill.id === "vibe-wise-learn") &&
      data.some((skill) => skill.id === "vibe-wise-reset")
        ? data
        : undefined,
    )
    console.log(`smoke: skills ok (${skills.length})`)

    await waitFor(base, password, "/api/plugin", (data) =>
      data.some(
        (plugin) => plugin.id === "vibe-wise" && plugin.state?.status === "active",
      )
        ? data
        : undefined,
    )
    console.log("smoke: plugin active")

    if (!process.env.SMOKE_MODEL) {
      console.log("smoke: model check skipped (set SMOKE_MODEL to enable)")
      return
    }

    api(base, password, [
      "post",
      `/api/session/${session.id}/command`,
      "-d",
      JSON.stringify({ name: "vibe-wise/learn", text: "" }),
    ])

    await waitFor(
      base,
      password,
      `/api/session/${session.id}/context`,
      (data) => (loadedLearnSkill(data) ? data : undefined),
      MODEL_TIMEOUT_MS,
    )
    console.log("smoke: learn skill loaded")
  } finally {
    if (server) server.kill("SIGTERM")
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`smoke: failed: ${error.message}`)
  process.exitCode = 1
})
