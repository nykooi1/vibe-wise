/**
 * VibeWise for OpenCode V2.
 *
 * The plugin registers two commands, two hidden skills, and the prompt and
 * context hooks. It keeps the same .vibe-wise notes as the Claude Code
 * plugin.
 */

import {
  buildLearnCommand,
  buildLearnPrompt,
  buildResetCommand,
  buildResetPrompt,
  hasLearnSkill,
  hasResetConfirm,
  loadGuides,
  RESET_MARKER,
  restoreNote,
  withTimeout,
} from "./core.js"

const RESET_SESSION_LIMIT = 500
const RESET_TTL_MS = 10 * 60 * 1000
const SESSION_LOOKUP_MS = 2000
const FAILURE_LOG_LIMIT = 500

function markReset(sessions, sessionID) {
  if (sessions.size >= RESET_SESSION_LIMIT) {
    sessions.delete(sessions.keys().next().value)
  }
  sessions.set(sessionID, Date.now())
}

function commandText(base, prompt) {
  const extra = typeof prompt?.text === "string" ? prompt.text.trim() : ""
  if (!extra || extra.startsWith("/")) return base
  return `${base}\n\nLearner request: ${extra}`
}

export function createPlugin({ logger = console } = {}) {
  return {
    id: "vibe-wise",
    async setup(ctx) {
      if (ctx.options?.enabled === false) return
      const guides = loadGuides()
      const learnGuide = buildLearnPrompt(guides)
      const resetGuide = buildResetPrompt(guides)
      const learnCommand = buildLearnCommand()
      const resetCommand = buildResetCommand()
      const resetSessions = new Map()
      const loggedFailures = new Set()

      await ctx.command.transform((editor) => {
        editor.add({
          name: "vibe-wise/learn",
          description: guides.descriptions.learn,
          async execute({ sessionID, prompt, delivery }) {
            await ctx.session.prompt({
              ...prompt,
              sessionID,
              delivery,
              text: commandText(learnCommand, prompt),
            })
          },
        })

        editor.add({
          name: "vibe-wise/reset",
          description: guides.descriptions.reset,
          async execute({ sessionID, prompt, delivery }) {
            // Mark the session before the prompt is admitted. A concurrent
            // context hook must not inject the restore note.
            markReset(resetSessions, sessionID)
            try {
              await ctx.session.prompt({
                ...prompt,
                sessionID,
                delivery,
                text: commandText(resetCommand, prompt),
              })
            } catch (error) {
              resetSessions.delete(sessionID)
              throw error
            }
          },
        })
      })

      await ctx.skill.transform((editor) => {
        editor.add({
          id: "vibe-wise-learn",
          name: "VibeWise Learn",
          description: guides.descriptions.learn,
          path: guides.learnSkillPath,
          content: learnGuide,
          // Learning starts only when the learner asks for it.
          autoinvoke: false,
        })

        editor.add({
          id: "vibe-wise-reset",
          name: "VibeWise Reset",
          description: guides.descriptions.reset,
          path: guides.resetSkillPath,
          content: resetGuide,
          // Reset starts only when the learner asks for it.
          autoinvoke: false,
        })
      })

      await ctx.session.hook("prompt", (event) => {
        // The reset prompt itself must not clear its own flag.
        const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
        if (text.includes(RESET_MARKER)) return
        // A new user turn ends the reset conversation.
        resetSessions.delete(event.sessionID)
      })

      await ctx.session.hook("context", async (event) => {
        try {
          const started = resetSessions.get(event.sessionID)
          if (started !== undefined) {
            const expired = Date.now() - started >= RESET_TTL_MS
            // Keep the restore note out of the reset conversation until the
            // confirm command runs or the reset flag expires.
            if (!expired && !hasResetConfirm(event.messages)) return
            resetSessions.delete(event.sessionID)
          }
          // Read the session each step. A cached location goes stale after a
          // session move, and the lookup is cheap next to a model call. Bound
          // it so a slow lookup cannot delay the model request.
          const session = await withTimeout(
            ctx.session.get({ sessionID: event.sessionID }),
            SESSION_LOOKUP_MS,
          )
          if (!session || (typeof session.parentID === "string" && session.parentID !== "")) {
            return
          }
          const directory = session.location?.directory
          if (!directory) return
          const note = restoreNote(directory, hasLearnSkill(event.messages))
          if (note) event.system.push({ type: "text", text: note })
          loggedFailures.delete(event.sessionID)
        } catch (error) {
          // Learning must never block a coding session. Log once per session
          // so a persistent lookup failure does not flood the server log.
          if (!loggedFailures.has(event.sessionID)) {
            if (loggedFailures.size >= FAILURE_LOG_LIMIT) {
              loggedFailures.delete(loggedFailures.values().next().value)
            }
            loggedFailures.add(event.sessionID)
            logger.error("[vibe-wise] restore failed", event.sessionID, error)
          }
        }
      })
    },
  }
}
