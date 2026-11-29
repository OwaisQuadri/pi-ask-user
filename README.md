# pi-ask-user

A Pi extension with interactive questions and session-scoped autonomous policy guidance.

## What it does

- **Three answer modes.** Pick one option, pick several (`multiSelect: true`), or type free text when no options are given.
- **Other is always available.** Every option list has an Other choice, so you are never stuck with the agent's options.
- **Recommended first.** The agent puts its recommended option first and marks it.
- **Clipboard paste.** Paste text or an image into a free-text answer.
- **Subagent routing.** A child session's question goes to the main interactive session through Pi's event bus. One question shows at a time, and the others wait in a queue.
- **Secure field.** With `secure: true`, the agent gets a handle such as `{{secret:3f9a01bc}}`, never the value. In the terminal interface, the value shows as you type, and Ctrl+T masks it; RPC mode has no mask. Later tool results and messages sent to the model show the handle in place of any value of 8 or more characters. The extension emits `ask-user-question:secret` with `{ handle, value }` on Pi's in-process event bus, so another extension, such as pi-credentials, can use or save it. Handles last until Pi exits.
- **Direct calls only.** `ask_user_question` and `autonomous_mode` use Pi's `model-only` exposure. In every session that loads this extension, the model calls them directly; codemode scripts and other tools cannot, because a script timeout would cancel the question and lose the answer. A question tool that another extension registers keeps its own exposure setting.
- **Herdr status.** The extension emits `herdr:blocked` while it waits for you, so your workspace shows that the agent needs you.

## Install

This extension requires Pi 0.99.0 or later. It uses `model-only` tool exposure, nested tool calls, and the public `agent_before_settle` boundary.

Install from this repository's Git URL:

```sh
pi install git:<this repository URL without https://>
```

## Tool parameters

| Parameter | Type | Purpose |
|---|---|---|
| `question` | string | The single question. Ask one question per call. |
| `details` | string, optional | Context shown under the question. |
| `options` | array, optional | `{ label, value?, description? }`. Omit for free text. |
| `multiSelect` | boolean, optional | Allow more than one answer. |
| `secure` | boolean, optional | Collect a secret. Free text only. Returns a handle, not the value. |
| `policy` | object, optional | Exact task metadata for autonomous guidance. During active autonomy, missing metadata returns a routing error. |

## Autonomous policy guidance

Use `/autonomous on`, `/autonomous resume`, `/autonomous off`, or `/autonomous status` in the owning terminal session. Tab completes the subcommands.

Start with `/autonomous on`. The agent runs a scope interview, one human question at a time, then prepares required credentials and permissions. Automatic replies are off during preparation.
After approval ends, use `/autonomous resume` to continue the same work. The agent skips the interview, rebuilds the scope from the conversation, and starts from the last approved task ID, scope, protected actions, principle sources, credential names, and decisions in this session. It also works while preparation from `/autonomous on` is active. It sets a new expiry and requests approval at once. It asks a question only when an essential fact is missing. You still choose **Approve and start**. A session start, switch, fork, or tree change clears the remembered scope.
The final sheet shows the task, settled decisions, access checks, credential names, limits, principle sources, and expiry. Choose **Approve and start**, **Edit scope**, or **Cancel**. No raw-data editor is required. Cancel is the default.

The `autonomous_mode` tool accepts `action: "prepare"`, `"on"`, `"off"`, `"status"`, or `"task_complete"`.
Use `prepare` for the interview and access checks, then `on` with the settled scope. At least one nonsecret human answer must be collected during preparation before the approval sheet can open; `/autonomous resume` waives this requirement. Proposals never grant authority.
An agent cannot revoke active approval with `off`, `prepare`, or `on`. To replace the scope, the user first runs `/autonomous off`, then starts preparation again. Cancellation during preparation leaves autonomy off.

Identify foreseeable approvals, recovery choices, budgets, and stop conditions during preparation. Make reversible decisions within the approved scope, keep the evidence and reversal steps, and report them afterwards.

Use the existing credential controls for registration and grants, including owner authentication with Touch ID. Put commands that the user must run in normal chat, not a question dialog. Do not perform an operation with side effects just to trigger a grant.
Before the final sheet, the extension checks required credential names through `cred_list` and refuses unverified or ungranted credentials. Other access checks remain agent-reported evidence for human review. Per-use authentication still applies; preparation cannot preapprove future privileged commands.

The footer shows preparation, running, deferred-question, and waiting states. `/autonomous off` stops the mode. Non-owning background sessions keep their existing behavior.

The reviewed scope contains:

| Field | Purpose |
|---|---|
| `taskId` | The exact task identifier. |
| `scope` | The exact task boundary. |
| `protectedActions` | Exact `{ action, target, bounds }` tuples. Use an empty array for no protected-action guidance. |
| `principleSources` | Existing readable owner file paths. Relative paths resolve from the owning session's working directory. |
| `expiresAt` | A future date-time, preferably ISO 8601. The human reviews this finite expiry. |
| `preparation` | `decisions` lists settled scope decisions; `credentials` lists required registered names or an empty array; `accessChecks` lists completed checks or explicitly states that no access is required. |

Keep the scope nonsecret. Reference existing principle files instead of copying personal policies into the scope or extension.
The extension verifies that the files exist and are readable. Guidance tells the agent to read them before deciding.
It does not copy their text, interpret their policies, or use a separate decision service.
Supply the existing personal `AGENTS.md`, `ostack-o-mode`, and live pstack `poteto-mode` plus `playbooks/autonomous-run.md` references for human review.
Those owners define decision policy and personal precedence. This package does not keep another policy file.

An approval record lives only in extension memory. It includes the reviewed scope, session ID, approval ID, timestamp, and `interactive-user` provenance.
It is not restored from conversation history or inherited by another session.
Switching, forking, navigating the conversation tree, shutdown, or reload clears it.

The host has no task-completion event. Close the task explicitly with `autonomous_mode` and `{ "action": "task_complete", "taskId": "the-approved-task-id" }`.
Only the user can revoke approval with `/autonomous off`. An agent `off` call leaves approval unchanged. For a real blocker, report the evidence and recovery path, keep the task open, and continue unaffected authorized work. Use `task_complete` only after verified completion, not to avoid a blocker.
The time bound expires even if the caller omits task completion.
A normal agent turn ending does not imply task completion.

### Open-task continuation

Open-task continuation uses the public `agent_before_settle` boundary.
Active approval marks this session's task as open until matching `task_complete`, revocation, or expiry.
After a completed response, the extension adds one labelled custom guidance entry and requests continuation when no other continuation, pending input, or live native subagent work owns the next step.
The entry uses the same approved principle references and safety envelope as question guidance. It is not a synthetic user answer.
It does not use global workspace allocations or add another task tracker.

Waiting for native subagents is allowed. The extension reads current-session status through the documented pi-subagents event-bus RPC(remote procedure call).
It checks the ping capabilities and the versioned fleet response, including `totalActive` and omitted entries.
Native completion wakes and bounded supervisor reminders keep their own ownership. This extension adds no polling, heartbeat, or wake subscription.
It does not restart user aborts. After host retries end with a connection error, active autonomy retries after 30 seconds. Repeated failures double the wait up to five minutes. The footer shows the retry time and `/autonomous off`. User input cancels the pending retry. Revocation, task completion, session changes, and expiry also cancel it. Recovery carries an AI label, grants no new authority, and keeps the selected model. Other provider errors keep their existing behavior.

Native exhausted-reminder entries report a blocker without revoking approval or marking the task complete.
A passive settlement observer handles those entries even when the native hook runs later.

Pi-subagents is not a required dependency. Absence requires a bounded ping with no responder, no native tools in Pi's configured tool registry, no ready advertisement, and no unresolved native notice.
With evidence of native integration, missing RPC, unsupported capabilities, malformed replies, or a status timeout are compatibility blockers, not an empty queue.
Each RPC request has a five-second limit and no retry. A blocker reports an explicit diagnostic and suspends automatic continuation for that boundary; it neither revokes approval nor closes the task.
Approval, session identity, pending input, and abort state are checked again after asynchronous reads.
Status reads are observational, not an atomic transaction with another extension's completion wake.

### Question matching

To request guidance for a routine reversible decision, supply metadata like this:

```json
{
  "question": "Which local implementation fits this task?",
  "policy": {
    "taskId": "picker-update",
    "scope": "Update the picker layout",
    "kind": "routine",
    "isReversible": true
  }
}
```

The `taskId` and `scope` must exactly match the human-reviewed record.
For protected-action guidance, use `kind: "protected"` and a `protectedAction` with an exact approved `action`, `target`, and `bounds`.
Matching uses string equality, without wildcard expansion, semantic inference, or numeric range interpretation.
Use `kind: "approval"` for enablement, widening, or any request for new authority. During active autonomy it is deferred, not asked.
Use `kind: "information"` only for essential information that the user alone holds, not an implementation choice the agent can investigate. During active autonomy it is deferred, not asked.
Metadata classifies a question; it cannot grant authority or amend the approved record.

A matching nonsecure routine question returns **AI (artificial intelligence) AUTO-REPLY** and **AUTOMATIC POLICY GUIDANCE** with scope, principle references, authority limits, and the approval identifier. The terminal shows a compact AI label; expand the result to inspect the full guidance.
Its details use `status: "policy-guidance"`, `provenance: "automatic-policy-guidance"`, and an empty `answers` array.
The agent resolves the routine decision within that guidance. The reply is never a human answer, selected option, or new approval.
Human answers use `provenance: "interactive-user"`.

During active autonomy, missing or mismatched metadata returns an **AI ROUTING ERROR** tool error without opening a user dialog. The agent must resolve routine work or retry with the exact task metadata and an appropriate human-input kind. A routing error never grants authority.

During active autonomy, no question opens a dialog. Secure fields, approval and essential-information questions, and unmatched protected actions return **DEFERRED TO USER** with `status: "deferred"` and an empty `answers` array. The extension records the question and asks nobody. The reply is not consent or an answer. The agent must not perform the action. It continues unaffected work and lists each deferred question, with evidence and a recommended answer, in its final report.
The footer shows the deferred count, and `/autonomous status` lists each question once, on one line, with control and invisible formatting characters removed and a 300-character limit.
While questions are deferred, `task_complete` is refused and approval stays active.
Suppose the agent answers a continuation entry and calls no tool other than `ask_user_question` or `autonomous_mode`, and no child work is still running. Continuation then stops, the footer shows **Waiting on you**, and the extension emits `herdr:blocked`.
When a new agent run starts from a message that you typed, the list clears and continuation resumes. These do not clear it: a typed message that another extension handles without a run, a message typed while the agent is running, and messages from extensions or RPC. Revocation and expiry also clear it.
Without active approval, ordinary question behavior is unchanged.

Routine child RPC questions during active autonomy receive an AI routing error that directs them to their supervisor. Approval, essential-information, and secure child questions are deferred the same way and tell the child to report a blocker to its supervisor. No approval record is sent to the child. Outside active autonomy, child questions keep their existing interactive route.
RPC and child instances cannot enable the mode or receive the owning session's approval.
Use the owning terminal session explicitly for approval; this extension does not infer ownership from `hasUI` alone.

### Authority limits

This mode is not execution authorization or a sandbox.
Credential controls, native permission prompts, command guards, and human-only merges remain authoritative.
Even an exact protected-action match only provides guidance about an existing boundary.
It never approves execution or bypasses another control.
Model-supplied text cannot create an approval.

## Trusted runtime presentation acknowledgment

An in-process caller can emit `ask-user-question:rpc:ask` with
`{ requestId: string, params: AskUserQuestionInput, signal?: AbortSignal, onPresented?: () => Promise<void> }`.
The callback is not a tool parameter and cannot travel over JSON RPC. Replies retain
`ask-user-question:rpc:ask:reply:${requestId}` and the existing result shape.

When supplied, the callback runs once in a microtask after the first question render
returns and the immutable content and controls are installed. All answer input,
including rejection and deferral, waits for successful acknowledgment. Early input
is discarded, not replayed. Escape cancels while acknowledgment is pending.
Callback rejection, invalid callback returns, abort, disposal, session changes, and
shutdown fail closed without interactive-user success. Invalid supplied callbacks
are rejected; omit the property to retain ordinary question behavior.

The hooked surface preserves question details, option labels and values without
trimming. It permits a single explicit management option; ordinary questions still
require at least two supplied options. Plain content is hard-wrapped without
dropping whitespace. Tabs display as `␉`; returned context keeps the original tabs.
Other terminal control characters except newlines are rejected rather than interpreted.
Long details scroll with Page Up/Down or Ctrl+U/D in the same question surface;
actions remain visible. A terminal too small to fit the actions cancels rather
than silently clipping them. Resizing and scrolling do not change the proposal.

This is a trusted same-process integration, not a malicious-extension sandbox.
The caller owns the exact content digest, request identity, callback invalidation,
and durable approval validation. Rendering acknowledgment is not proof that the
human read every line, nor proof of a physical terminal flush. The host still owns
actual visual and interactive verification. Existing AI guidance remains AI guidance
and never gains human provenance from the callback.

## Test

```sh
npm test
```

## License

MIT
