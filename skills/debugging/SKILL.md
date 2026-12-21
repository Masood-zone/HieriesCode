---
name: debugging
description: Use when something is broken, a test fails, an error or stack trace appears, or behaviour differs from what is expected. A systematic reproduce → hypothesis → experiment → fix-the-cause → re-run process instead of guessing.
---

# Debugging

1. **Reproduce first.** Run the failing command, test or page yourself (run_command) and copy the real error and stack trace. No test? Write the smallest repro you can (`node -e`, a scratch script, a curl). If you can't reproduce it, say so before editing anything, and ask for the exact steps.
2. **Read the evidence.** Start at the first stack frame in the user's code (not node_modules). Read that function and its callers. Write down actual vs expected.
3. **One hypothesis, one sentence.** "X is undefined because findUser compares a string id to a number." No code changes yet.
4. **Cheapest experiment.** A temporary log, a one-liner, a search for other callers. Confirm or discard. If discarded, go back to 2 with what you learned; don't stack guesses.
5. **Fix the cause, not the symptom.** These are not fixes:
   - swallowing errors (empty `catch`, `catch { return null }`)
   - `?.` or `|| default` sprinkled where the value should never be missing
   - editing, skipping or deleting tests so they pass
   - special-casing the one input from the bug report
   If the user's belief is wrong and the code is right, explain and change nothing.
6. **Re-run the same repro** from step 1, then the related tests. Remove temporary logs and scratch files.
7. **Report:** the root cause in one sentence, the fix, how you verified it, and anything you suspect but didn't verify.

## Stuck?
Two failures of the same kind means your model of the problem is wrong. Stop editing. Re-read the error from scratch, list what you know for sure, and pick a different hypothesis (often: the bug is upstream of where it shows). Ask the user if you need information only they have.

## Quick checks by stack
- **Web / frontend:** hydration mismatch (server vs client render: dates, `Math.random`, `window` during SSR); stale build (`.next/`, `dist/`, Vite cache: rebuild); CORS (check the response headers, not the client); env var scope (`NEXT_PUBLIC_` / `VITE_` for client code, server-only otherwise); a cached service worker.
- **Backend:** missing `await` / unhandled promise; transaction boundaries (work outside the transaction, or a rollback hiding the real error); N+1 queries; string vs number ids from params and query strings; timezones (UTC in the DB, local in the code).
- **General:** wrong working directory or relative path; PATH and tool versions; file permissions; env var missing (check that the code loads `.env`, don't read `.env` itself); version mismatch between the lockfile and the docs you're reading; shared objects mutated in place; off-by-one; cache keys that miss an input.
