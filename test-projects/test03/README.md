# test03

Sample project for trying **voice mode** (`@co-reiner/voice`) with Microsoft 365 Copilot: a small set of
planning documents for a made-up product, the kind a room would talk through. Committed with the repo; its
`.reiner/` folder (browser profile, state, voice settings) is ignored by the root `.gitignore`.

- `docs/launch-plan.md`, `docs/budget.md`, `docs/requirements-abc.md`: documents to mention in the
  conversation ("in the requirements doc we said…"), so the model asks for them.
- `notes/`: where to ask for things to be saved ("Reiner, save a summary as notes/summary.md").
- `reiner.cmd` (PowerShell) and `reiner` (bash) run the CLI from source with this folder as the project.

## Trying voice mode

From this folder:

1. `.\reiner.cmd` (or `./reiner`), and sign in to Copilot the first time (this folder has its own browser
   profile).
2. `/plugin add ../../reiner/packages/voice` registers the plugin from the repo, then restart Reiner.
3. `/voice install` once, then `/voice start` and answer the consent question.
4. Talk. Things to try:
   - "Reiner, what are the three biggest risks in the launch plan?" (it should ask for the file first)
   - "In the budget we set aside money for marketing…" with nobody saying the name (with following along
     on, it should ask for `docs/budget.md` and otherwise stay quiet)
   - "Reiner, draw a diagram of the launch phases." (a diagram on screen, a short spoken line)
   - "Reiner, save a summary of this discussion as notes/summary.md." (a change you confirm with y/N)
   - Press Esc while it speaks; talk while it is answering.
5. `/voice stop`.
