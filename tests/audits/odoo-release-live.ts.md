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

# Audit: odoo-release-live.ts (2026-12-05)

## What failed
Five runs on 2026-12-05, each at [4b], while the story moved from the shared model to a scripted model the suite serves itself
(owner, 2026-12-05: "I just don't want to rely on the output"). Steps [1] to [4a] passed in every run. None was Koala failing;
each was the suite:
1. The scripted model was given to Koala at this computer's LAN address. Koala took the endpoint and then refused it whenever a
   run chose its model: "10.0.0.130 is a private, loopback or reserved address. Only mesh addresses (100.64.0.0/10) and public
   addresses are allowed." The executor and the judge ended before a single model call.
2. The memory keeper, which runs on the owner's default model while the story goes, asked something the script had no answer for.
3. The judge of the executor's task (`record_verdict`) asked something the script had no answer for.
4. The question the executor's procedure asks of that verdict ("Does this verdict say the work meets what was expected?") had no
   answer in the script. A fifth run still had none: the rule written for it matched the verdict as plain text, while Koala hands
   the judge's outputs over as JSON (`{"result": "The work is met: …"}`); its unit test had assumed the shape instead of reading it.

## The cause
The script was written from one earlier run's traces of the executor and the leaf's judge, and the steps after them were found one
run at a time, and once from a shape guessed rather than read from the trace. Every step in the story that asks the model should have been listed from its procedures before the first run.

## How it is now built
- The suite serves the scripted model at the mesh address Koala holds for the owner's machine, which Koala allows as the owner's own.
- The script (`tests/lib/adoption-story-script.ts`) plays every step that asks the model on the story's success path, read from
  the procedures: the executor (export, odoo-check, commit, its answer), the task's judge (its own odoo-check, `record_verdict`
  met, its answer), the verdict question (yes only for that judge's "met"), the leaf's judge (its own odoo-check, `settle_leaf`
  verified, its answer) and the memory keeper (keeps nothing). The judges settle only on a line their own passing check prints.
- A request the script has no answer for ends the suite at once, naming it. Each rule has a unit test, seen failing first, whose
  request is the shape Koala sent in a run's traces.
