---
name: pool-dispatch
description: Pick a worker agent and model for each task in an Agent Pool session. Use before delegating with `pool spawn`; only applies where the `pool` command exists.
metadata:
  managed-by: agent-pool
---

# Pool dispatch

In an Agent Pool session you delegate with `pool spawn <agent>:<model> "<task>"`.
Run `pool models` to see the live pool: Agent Pool re-checks every CLI every few minutes and
leaves out models that hit a quota, a rate limit or an outage, so what it lists can be used now.
Each line is one agent, cheapest model first, tagged `fast`/`balanced`/`strong`, `free`/`paid`
and `images`.

## Pick the model

1. **Smallest that can do it.** Most tasks need a `fast` model. Move up only when the task needs it:
   - `fast`: lookups, summaries, searching code, small or routine edits, tests and boilerplate.
   - `balanced`: normal features and bug fixes that touch a few files.
   - `strong`: hard debugging, architecture, subtle reasoning, or after a smaller model failed.
2. **Free before paid.** Choose a `free` model whenever one fits. Use `paid` models last, only
   when no free model fits the task or the free ones are unavailable.
3. **Never** spawn an agent marked UNAVAILABLE, or a model listed as resting (it hit a limit or an outage).
4. Need images in the input? Choose a model tagged `images`.
5. Lines are already ordered cheapest first: when in doubt, take the first that fits.

## Keep it cheap

- Do the thinking yourself; send workers clear, self-contained tasks: the goal, the files,
  what "done" means, and the answer format. Ask for a short answer, not a transcript.
- Split big routine work into independent parts and run several `fast` workers at once.
- Check a worker's result before you build on it.
- Run `pool models` once before your first delegation, then again only when a spawn fails or
  about every 10 minutes of work. `pool models <agent> <word>` searches one agent's full list
  (for example `pool models opencode free`).

## When a spawn fails

- If the reply says a model hit a limit, it lists what is usable now: take the next one that
  fits. Don't retry the same model.
- After two failed workers on one task, do it yourself or tell the user what is blocked.
