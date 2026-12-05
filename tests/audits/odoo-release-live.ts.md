# Audit: odoo-release-live.ts (2026-11-09)

## What failed
Three runs on 2026-11-09 (in ship, then twice alone) stopped at the same place: the second release, prepared in slot b right after
stage 2b deletes the project's Infisical workspace and its reader (as when Infisical is wiped), failed about ten seconds in. The
release's reason was axios's bare "Request failed with status code 404", which named neither the service nor the request. It last
passed on 2026-11-05.

## The cause
In Koala's Infisical client (`infrastructure/services/InfisicalService.ts`), two faults together:
- It recognised a workspace Infisical no longer has only by the message `Project with ID …`. The Infisical the instance chart now
  runs (v0.167.0) says `Project with <id> not found`, without "ID", so the client never saw that the workspace was gone. That
  recognition is what drops the cached id and makes the workspace again, so it never happened.
- Two calls used the cached workspace id without going through that recognition at all: adding the project's new reader to the
  workspace (`createProjectReader`), and the id handed to Infisical's operator (`workspaceIdFor`). The first is what answered 404;
  the second would have pointed the operator at a workspace that no longer exists, the app silently getting no secrets.

The suite passed on 2026-11-05 because Infisical then ran from the old dev setup, which still answered `Project with ID`; the
instance chart's Infisical, which dev uses since step 3, does not.

## How it is now built
- A gone workspace is recognised by both forms of Infisical's message (`/^Project with (ID )?\S+ not found/`), tested with the exact
  words v0.167.0 answers.
- `workspaceIdFor` checks the cached workspace still exists before handing it out, and `createProjectReader` adds the reader through
  the same path, so both find or make the workspace again when Infisical lost it, as reading and writing secrets already did.
- Every error from Infisical now names the request it refused and what Infisical said (`Infisical answered 404 to POST
  /api/v2/workspace/…/identity-memberships/…: Project with … not found`). That message is what found the first fault; before, the
  release card showed only a status code.
- Proved: the suite passed whole on 2026-11-09 after the fix (both releases, the vault brought back, browser tests, cut-over,
  rollback and deletion), and the unit tests for each fault were seen failing on the old client.

## Found on the way
- A message from an outside service that Koala matches by its words breaks silently when that service changes its wording. The
  Infisical client was the case here; matching on status and structured fields where a service gives them is the safer pattern.

# Audit: odoo-release-live.ts (2026-12-04)

## What failed
Twice on 2026-12-04. The first run had no model at all (every turn "No models available"); model-live, which provisions the shared
model (TabbyAPI, turboderp/Qwen3.5-9B-exl3 at 4.00bpw, tool format qwen3_coder, reasoning on), fixed that. Then two runs stopped at
[4b]: the tree's run ended failed, "a judge could not settle its claim", with the leaf succeeded.

## The cause
The model ends its last turn inside its thinking. In both runs the executor and the judge did the work with tool calls (TabbyAPI's
log shows every call streamed and parsed; the judge's `settle_leaf` answered "settled … verified"), then wrote their closing summary
inside `<think>` and stopped with `<|im_end|>`, never writing `</think>`. TabbyAPI files all of it as reasoning, so the reply has
tool calls none and content empty, and the agent loop ends `empty`: "stopped without saying what it did". The judge's run failing
is what the grove run reads as a judge that could not settle, though the leaf was settled verified.

Evidence: the run traces' last `call-model` of each run hold `content: ""`, `finishReason: "stop"`, and the whole summary in
`thinking`, ending with no newline. Replaying the judge's exact last request against the shared model: through chat completions
2 of 8 replies empty; through raw completions on the prompt rendered by the model's own chat template, 1 of 10 ended with
`<|im_end|>` and no `</think>`, the other 9 closed it and answered. Koala's request and parsing are not at fault: tool calls arrive
whole, and an unclosed think block is the model's.

What to do about a model that answers only in its thinking (ask it again for its answer, read unclosed thinking as the answer, run
the final turn without thinking, or another model) is the owner's call and is not changed here.

A leaf whose executor failed ending ok, "claimed for its judge", is by design (`grove.next-task`'s `stopped` exit: a failed task
stops the work and the claim goes to the judge with what was attempted; covered in the grove handler tests).

## Fixed on the way
The executor ran `odoo-check addons/<module>`, a folder where odoo-check takes module names. Odoo installed nothing and logged
"Invalid tag /addons/<module>", and odoo-check reported FAILED with "(exit 0)", which the model spent ten turns reading. The export
tool's next step said only "check it installs with odoo-check". Now odoo-check refuses a folder at once, naming the command
(`odoo-check takes module names, not their folders: run odoo-check <module> addons`), and the export tool names that command.
