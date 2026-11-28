## Consult Room (second opinion from Claude)

To get a second opinion from Claude on a plan, a design choice, or a bug, run this in the terminal from the project folder:

```powershell
node "<consult-room>\consult.mjs" --task "<the question, with enough context>" --rounds 4
```

- It starts the Consult Room if needed and lets Claude and you take turns, up to `--rounds` messages, stopping early when both end with `AGREED`. It then prints the conversation. The owner can watch live at http://127.0.0.1:4545.
- Continue a room: `--room <id> --say "<follow-up>"`. List rooms: `--list`.
- Models (optional): `--claude-model claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5`, `--claude-effort low|medium|high|xhigh|max`, `--agy-model <id from "agy models">`. For quick checks use `--claude-model claude-haiku-5-5 --claude-effort low --agy-model gemini-3.8-flash-low`.
- Talking only reads the project (plan mode). Make any code changes yourself afterwards, or use Build mode.
- Build mode (you and Claude edit the code together): it is started by the owner on the page, with **Start building** in the room (not from this command). The room then runs both of you on a separate git copy and the owner presses Merge at the end. If a plan you agreed on is big enough to split, suggest that to the owner and say which files each side should own. While a build is running, don't edit the same project from this session.
- Never put patient or other personal data, passwords, API keys or secrets in a task. A folder the owner has marked private is refused: don't try another way in.
- Use it for decisions that matter (security, data, architecture, a fix you're unsure of), not for routine edits.
