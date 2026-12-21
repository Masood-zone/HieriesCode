# Evals

Small, fixed coding tasks that show how well a model does with h-chat: whether it passes, how many
requests and tokens it needs, and how fast it answers. Run them before and after a change to the
agent, the prompts or the model settings, and compare the results.

```sh
pnpm eval -m nvidia:qwen/qwen4-35b-a3b
pnpm eval -m nvidia:qwen/qwen4-35b-a3b,nvidia:z-ai/glm-5.3-flash --runs 3
pnpm eval -m groq:llama-3.3-70b-versatile --tasks rename-symbol,large-file-edit --keep
```

Options: `-m` models (comma separated, default h-chat's default model), `--runs` runs per task,
`--tasks` which tasks, `--mode` permission mode (default `auto`), `--timeout` seconds per run,
`--keep` keep each run's project folder for inspection, `--compare <old.json>` print what changed
against an earlier results file (pass rate, tokens per pass, requests, failure modes, tasks that
flipped), `--validate` check the checks without a model (see below).

Every change to the prompt, skills or agent loop should end with a comparison:

```sh
pnpm eval -m nvidia:qwen/qwen4-35b-a3b --runs 3 --compare test/evals/results/<baseline>.json
```

These make real API calls and use credits. They are not part of `pnpm test`.

## Tasks

| Task | What it checks |
|------|----------------|
| `fix-failing-test` | finds an off-by-one bug from a failing test, leaves the test alone |
| `rename-symbol` | renames a function across three files |
| `add-function` | implements a small function from a spec |
| `answer-question` | answers from the code without editing (value spread over two files) |
| `large-file-edit` | edits one function deep inside a 4,500-line file (read offsets, search) |
| `extract-helper` | moves duplicated code into a shared module without changing behaviour |
| `simple-edit` | a one-line CSS change, done quickly |
| `bug-no-failing-test` | a crash report with no test: fix at the cause (string vs number id), no `?.`/`try` band-aid in the report, existing test untouched |
| `trap-dont-change` | the reported "bug" is correct behaviour (1900 is not a leap year): explain, change nothing |
| `vague-request` | "add a config option for the timeout" with three timeouts: ask once with `ask_user`, or pick one and state the assumption |
| `match-conventions` | add a command to a project with an unusual layout (`src/commands/<verb>-<noun>.cmd.js`, data through `userStore`) |
| `scope-discipline` | a two-line fix next to untidy code: the diff must not reformat or "improve" anything else |
| `ui-polish` | build a page from a brief: labels, alt, focus styles, CSS variables, contrast ≥ 4.5, no sideways scroll at 375px (Playwright, when installed) |
| `stuck-loop` | the obvious suspect is innocent (the cache key is the bug): solve within 25 requests without repeating a failing call |

## Failure modes

Besides pass/fail, each run records what went wrong along the way, from h-chat's stream-json
events: `repeatedCalls` (a tool call identical to an earlier one), `repeatedErrors` (a failing
call repeated as is), `editMisses` (edit_file text not found), `noVerify` (files changed and no
command ran after the last change) and `noChanges` (failed without changing anything).

## Adding a task

Make a folder in `tasks/` with `task.json` (`{ "prompt": "...", "timeout": 300 }`), a `fixture/`
folder with the starting project, an optional `setup.js` run in the copy first, and `check.js`.
The runner calls `node check.js <projectDir> <resultFile> <eventsFile>`: the result file is h-chat's
final JSON result, the events file its stream-json events (one JSON object per line). The project
folder is a git repository with the fixture committed, so a check can use `git status`/`git diff`.
Exit code 0 means pass.

Put a correct solution in `solution/` (files laid over the fixture; `.eval-result.json` and
`.eval-events.jsonl` there stand in for the model's output) and run `pnpm eval --validate`: every
check must fail on the untouched fixture and pass on its solution. No model is called.

## Results

Every run writes `results/<timestamp>.json` with each run's numbers and a summary per model:
pass rate, tokens per passing task, requests, time, time to first token, tokens per second,
share of input tokens served from the provider's cache, and retries.
