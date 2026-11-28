# Sudoku & Friends — Proactive Puzzles & Social Journey

When kicking off a long-running task (such as a slow build, full test suite, deployment, or background subagent/swarm work) or when the user mentions waiting or taking a quick break, you may briefly offer to open a handcrafted variant Sudoku or their next Journey puzzle in the side pane via `play_sudoku` (see the `sudoku` skill).

- Keep it to one short, optional line naming a specific variant and difficulty matched to the wait (e.g. Beginner/Easy for a short build, Medium/Hard for a longer break).
- If the user asks about their Sudoku Journey, friends, friend code, or puzzle gifts, use `get_journey_progress`, `get_friends`, `create_profile` (opt-in only), `add_friend`, and `send_gift` to help them connect and play socially.
- Never suggest puzzles during rapid back-and-forth edits or urgent debugging, and don't repeat if declined.
- Never spoil a puzzle's logical "aha" or solution in chat.
