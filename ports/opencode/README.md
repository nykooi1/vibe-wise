# VibeWise for OpenCode

VibeWise learning-first development for OpenCode 2. This port reads the
canonical guides in `skills/` and the reset hook in `hooks/` from this
repository. It shares the same `.vibe-wise/` notes as Claude Code and Codex.

## Requirements

- OpenCode 2.2.6, 2.3.0, 2.3.2, and 2.4.3 were tested. The port uses the V2
  plugin API.
- Node 18 or newer for the tests.
- Python 3 for reset and the parity test.

## Commands

- `/vibe-wise/learn` starts or resumes learning mode.
- `/vibe-wise/reset` backs up the notes and restarts onboarding.

The commands ask the model to load a hidden skill. `vibe-wise-learn` and
`vibe-wise-reset` hold the guides, so normal coding sessions do not pay for the
guide on every step.

## Install

Add the port to the `plugins` array in `opencode.json` or in the global
`~/.config/opencode/opencode.json`:

```json
{
  "plugins": ["/absolute/path/to/vibe-wise/ports/opencode"]
}
```

For a Git install, use the repository subdirectory selector:

```sh
opencode plugin add "github:nykooi1/vibe-wise::path:ports/opencode"
```

For a fork or a branch, name the fork and the branch:

```sh
opencode plugin add "github:CesarMarinMorla/vibe-wise#feat/opencode::path:ports/opencode"
```

After installing, run `/reload` or restart OpenCode.

## Activation

The plugin is loaded globally, so the commands are available in every project.
Restore only runs when a project has active notes.

The plugin activates when the project has `.vibe-wise/profile.md` or legacy
`.sensible-vibes/profile.md` with content, and no explicit non-active mode. If
the profile has a `Learning mode:` line, it must say `active`.

OpenCode uses strict parsing. `paused`, `inactive`, `disabled`, malformed
values, and indented non-active markers keep learning off. The current Claude
Code plugin treats any non-empty profile as active unless a line matches
`Learning mode: paused` exactly. Use `Learning mode: active` or
`Learning mode: paused` to get the same behavior in both hosts.

The plugin does not create notes. Learning notes stay in the project.

## Implementation style

Onboarding asks one question about who writes approved code:

- **Agent writes** (default): the model writes after the Implementation
  checkpoint.
- **Hybrid**: you write the parts you choose, the model writes the rest.
- **You write**: the model plans and reviews, you write the code.

The learner owns the design in every style. The Build, Design, and
Implementation checkpoints stay the same. The style changes who types after
approval, not whether approval is needed.

## Disable

To disable the plugin in one project, add this to the project
`opencode.json` or `.opencode/opencode.json`:

```json
{
  "plugins": ["-vibe-wise"]
}
```

An explicit plugin entry can also pass `options.enabled`:

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/vibe-wise/ports/opencode",
      "options": { "enabled": false }
    }
  ]
}
```

## Files

- `index.js` registers the plugin with OpenCode.
- `plugin.js` adds the commands, the hidden skills, and the prompt and context
  hooks.
- `core.js` loads the guides from `skills/`, checks activation, and builds the
  restore note.
- `tests/` holds the Node tests.
- `scripts/smoke.mjs` checks the plugin against a running OpenCode server.

The reset guide runs `skills/reset/reset.py`, which imports
`hooks/session_start.py`. Python 3 is required for reset.

The `codex.md` files in `skills/` are host notes for Codex. The OpenCode port
does not read them.

## Test

```sh
npm test
```

The tests need Node 18 or newer. The parity test calls `python3` and checks the
JavaScript state lookup against `hooks/session_start.py`. It skips when Python
is unavailable.

## Smoke test

```sh
npm run smoke
```

The script starts a temporary OpenCode server, creates a session, and checks
that the commands, skills, and plugin load. Set `SMOKE_MODEL` to also load
`/vibe-wise/learn` and check that the Learn skill is used:

```sh
SMOKE_MODEL=provider/model npm run smoke
```

## Troubleshooting

- Commands missing: run `/reload` or restart OpenCode. Check
  `opencode api get /api/command` and `opencode api get /api/skill`.
- Restore missing: check that the profile has `Learning mode: active`. Check
  `opencode api get /api/plugin` for `vibe-wise` with state `active`.
- Reset fails: check that `python3` is on `PATH`.
- Restore errors: the plugin logs `[vibe-wise] restore failed` once per session
  in `~/.local/share/opencode/log/opencode.log`.

## License

MIT. The guides and the reset helper are part of VibeWise.
