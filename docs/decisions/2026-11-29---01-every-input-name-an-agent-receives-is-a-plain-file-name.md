# Every input name an agent receives is a plain file name

**Status:** current

## Context

A run start already holds `inputAttachmentRefs` to the caller's own staging area and to a plain
file name (`2026-11-22---01`). A gate decision's attachment refs were only ever checked for
containment inside the run's own storage tree (`2026-11-12---01`) — their *names* were never
checked at all, so whoever may decide a gate could hand the next agent an input named however they
liked. The agent entrypoint then used every input name twice: once as text spliced into the
program that looks up its object key, and once as the file's path below its inputs folder,
verbatim. A name that rewrote the lookup program could read the container's environment; a name
with parent-directory segments could place a file anywhere the agent's user could write, before
the agent ever started.

## Decision

**The gate-decision intake holds every attachment's name to the same plain-file-name rule a run
start already applies**, through the one shared definition (`UploadService.isPlainFileName`) —
neither intake keeps its own copy. `RunService.parseAttachmentRefs` iterates each entry's name
alongside its value, inside the same loop that already checks containment, and refuses the whole
decision with a fixed message (`ATTACHMENT_REFS_NOT_PLAIN`) that names no entry. This runs before
the story-version re-check, the claim, `GateFinalizeService.requestApproval`, and the signal, on
every path that reaches it: a reviewer's decision, a decision the system makes on a run's behalf,
an approval that finalizes asynchronously, and an approval a story-version re-check turns into a
re-route.

**The internal writes that later record a gate's attachments keep their containment-only check.**
The orchestrator's completion of the gate and the finalizer's gate record only ever carry names
this intake admitted, names the server built itself, or an approval held from before this change —
so re-judging the name there would cost an extra check with nothing left for it to catch. A row
stored before this change, under a name the intake would now refuse, is neither re-checked nor
rewritten; it is caught by the entrypoint instead, at the point described below.

**The agent entrypoint restates the same predicate in shell, as the last step before a name
becomes a path, independent of locale and of where the name came from.** The Worker's node config
pairs every input's key with its object key; the entrypoint reads that pairing once, as data, from
a single static `jq` filter — no character of a key is ever spliced into a `jq` program or a shell
command. Each key is judged on its JSON-encoded form before any transfer starts: it must be
exactly `<label>/<file>`, with both segments non-empty, built only from `A-Za-z0-9._-`, with no
run of two dots, and neither a lone dot — the same rule the server's sanitiser enforces, checked under a fixed `C` locale
so a multi-byte character can never widen the class. Membership in the required-inputs list is an
exact comparison against that same encoded form, never a raw substring match that a newline could
split. A key that fails is refused through the existing failed-callback path, before the agent
starts and before any other key in the same config is downloaded; the callback escapes the key so
no control character or non-ASCII byte reaches the node's error or its logs. This is defense in
depth: even a name that reached the entrypoint from a row stored before this change, or a template
that someday declares one carelessly, is refused at the one place that would otherwise turn it into
a path or a credential leak.

**One shared table of example names, asserted by both a Java test and a shell test, keeps the two
statements of the rule aligned.** A guard over every seeded template — production and the e2e
set — additionally holds every node label, group alias and declared artifact name to the same
rule, so a template that widens past the entrypoint's alphabet fails that guard instead of an
agent node in a live run.

## Consequences

- **A gate decision naming an attachment under a non-plain name now answers 400** before anything
  is recorded or signalled; the gate stays awaiting a decision. Every honest caller is unaffected —
  the web UI and every server-side writer already send only names the upload sanitiser produced.
- **The agent entrypoint refuses an input whose key is not `<label>/<file>` with both segments
  plain**, before the agent runs, rather than using it as program text or an unchecked path. This
  also catches a row stored before this change under a forged name: the node that would have read
  it now fails with a stated cause instead.
- **A gate decided before this change, holding a non-plain name, keeps that name.** It is neither
  re-checked nor rewritten; the agent entrypoint's own refusal is what stops it from reaching an
  agent. An install that hits this should treat it as a one-off: cancel the affected run and start
  a new one, since that decision cannot be made again.
- **Nothing about the manifest's `<label>/<name>` key format, the Worker, or the orchestrator
  changes.** A config from any current Worker reads the same.

## Rejected

- **Re-checking a gate's attachment names again at every internal write that records them**, the
  same placement already used for containment. One check covering every writer is simpler, but an
  internal write refused after the gate was already claimed would fail a node instead of answering
  the caller with a 400 — worse than refusing once, up front, at the only place a request supplies
  a name.
- **Letting the entrypoint accept any relative path with no `..`, `.` or empty segment**, rather
  than holding it to the server's own alphabet. Costs no coupling to the server's rule, but still
  lets a control character or a deeply nested path reach the inputs tree and the node's logs.
- **Resolving a key's path against the live inputs tree and checking it stayed inside**, rather
  than checking its shape up front. Gives the literal containment property, but resolution against
  a tree that does not exist yet at check time is easy to get subtly wrong, and would admit names
  nothing the server ever builds.
