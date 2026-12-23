# Every input name an agent receives is a plain file name

**Status:** current

## Context

Each input a node receives is a key in its config's `input_artifacts`, `<label>/<file>`, which the
agent entrypoint downloads to that path below its inputs folder. The label is a node label or a
declared group name, and the file is a declared artifact name or a gate attachment name. Seeded
templates write the declared names. A gate's attachment names come from the request that decides
the gate.

A run start already held its input names to a rule
(`2026-11-22---01-a-run-start-holds-its-input-refs-to-the-callers-staging-area.md`): every name must
be a plain file name, one the upload sanitiser leaves unchanged. The gate-decision intake did not.
`RunService.parseAttachmentRefs` checked that each attachment's object key sat inside the run's
storage (`2026-11-12---01-request-references-are-held-to-their-run.md`), but it took the name as
the request gave it. The entrypoint then trusted every key it was handed in two ways:

- **A name used as program text.** It built a `jq` program around each key, so a key could change
  what that program read from the config.
- **A name used as a path.** It wrote each download to the path the key spelled, so a key could
  point outside the inputs folder.

## Decision

**One rule, `UploadService.isPlainFileName`, admits every name an agent will receive as part of an
input path.** A plain name is exactly what `UploadService.sanitiseFilename` would produce from it.
So it is non-empty, uses only `[A-Za-z0-9._-]`, contains no `..`, and is not `.`.

**The gate-decision intake applies the rule to each attachment name.** `parseAttachmentRefs` is the
first thing `decideGate` does. It parses the refs once, and they must form a JSON object of text
values. Each name must then be plain, checked before its object key's containment. Any failure
refuses the whole decision with a fixed 400 that names no file:

- `attachmentRefs must be a JSON object of file names to object keys` for refs that are not that shape;
- `attachmentRefs must name each file by a plain file name` for a name that is not plain;
- `attachmentRefs must name objects inside this run's storage` for an object key outside the run's storage.

The intake covers both reviewer-decision paths that take refs from a request:

- **A plain decision.** This includes a send-back from a gate that has finalizing work. It claims
  the gate and signals.
- **A finalizing approval.** `GateFinalizeService.requestApproval` claims the gate and stamps the
  approval with the refs.

A refused decision does none of the following: claim the gate, stamp an approval, write guidance,
or signal the workflow. The gate stays awaiting a decision.

The server's other writers of gate refs take no name from a request:

- **A drift-hold re-route** (`GateFinalizeService.hold`) writes one guidance file under a name the
  server chose, `GateFinalizeService.GUIDANCE_FILE`.
- **`GateFinalizeService.claimHeld`** re-applies a held approval whose refs were admitted when it
  was requested.
- **A gate that approves itself as it opens** stamps no refs at all.

**The agent entrypoint restates the rule as the last check before a name becomes a path.** Step 1
of `agent-images/agent-base/entrypoint.sh` works as follows:

- **Reading the config.** One static `jq` filter reads every key and object key as JSON-encoded
  data. No part of a key is ever placed into a `jq` or shell program.
- **Judging each key.** The key is judged on its encoded form, under `LC_ALL=C`. It must be exactly
  `<label>/<file>`, with both segments plain. The encoded form means a newline cannot split one key
  into two, and a NUL cannot be dropped from the key that gets judged.
- **Order of checks.** Every key is judged before any download. One refused key fails the node,
  through the existing `fail_node_before_run` callback, before the agent starts and before anything
  in that config is fetched. The callback names the key only in shell-escaped form.

Valid inputs behave as before.

**One example table pins both statements of the rule together.**
`api-server/src/test/resources/plain-file-names.json` lists plain and non-plain names. It is read by:

- `PlainFileNameTableTest`, against the server's rule;
- `agent-images/agent-base/test/test-input-download.sh`, against the entrypoint's check under both
  the C and a UTF-8 locale.

`SeededTemplateNamesArePlainTest` holds the following to the server's rule:

- every node label, group name and declared artifact name in the production seeders;
- the same names in the e2e seeder.

## Consequences

- **A gate decision whose refs name a file by a non-plain name returns 400.** It returns 400 even
  when the object key is the run's own upload. A client that sends back exactly the refs its own
  upload returned sees no difference, because the upload already sanitises every name. The web UI
  does exactly that.
- **A config that carries a non-plain input key fails its node before the agent runs.** This holds
  whichever writer produced the key. The node is recorded failed with a readable reason. Nothing is
  downloaded.
- **A template author's names are held to the rule in the unit suite.** A label or artifact name
  outside it fails `SeededTemplateNamesArePlainTest` before it can reach a live node.
- **In-flight runs keep their stored refs.** The intake checks a decision as it arrives and never
  re-reads stored refs. The entrypoint still refuses any stored name that is not plain, at the next
  node that would download it.

## Rejected

- **Sanitising a non-plain gate attachment name instead of refusing it.** That never refuses a
  decision, but two names can collapse onto one path and silently replace one attachment with
  another. The run-start intake refuses rather than sanitises for the same reason.
- **Checking only in the entrypoint.** It is the last point before a path exists, but a refusal
  there fails a node after the gate has already been decided. The reviewer would learn of it only
  from a failed run. Checking at intake answers the reviewer at once and leaves the gate open.
- **Checking only at intake.** That trusts every present and future writer of `input_artifacts` to
  apply the same rule. The entrypoint's own check does not depend on where a name came from.
