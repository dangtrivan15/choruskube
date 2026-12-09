# Seeded templates name a model tier, not a model

**Status:** current

## Context

A seeded node's `model` and its per-iteration `model_first_iteration` / `model_subsequent_iteration` overrides were
the strings `opus` and `sonnet`. Every hop between the template and the runtime passes that string through verbatim
([the runtime contract](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md) carries it as
the request's `tier`), so a template written for one runtime named another vendor's models to every runtime. The
`ask_repos` tool already advertises `deep` and `fast`, and the Claude Code adapter maps them to `opus` and `sonnet`.

## Decision

**A seeded template names a tier, `deep` or `fast`, or no model at all.** `ModelTiers` holds the two names; no neutral
code names a vendor model. The adapter of each runtime maps a tier to its own model, so a template means the same
thing on every runtime and choosing a model stays inside the adapter.

**The prompts name tiers too.** The sentences that tell an agent which `model` to pass to `ask_repos` say `fast` and
`deep`, with the meaning they had.

**`opus` and `sonnet` stay valid.** Templates are version-gated, so the earlier versions stay seeded with those strings,
and runs frozen on them keep working: the Claude Code adapter passes any value that is not a tier to the CLI verbatim, and
`ask_repos` accepts `opus` and `sonnet` beside the tiers because those versions' prompts tell agents to pass them.
No neutral code names them.

**The content change is a version bump** for the four templates that carried a model: Feature Development, Story
Design, Task Delivery and Roadmap Provisioner. Delivery Check names no model and is unchanged.
`SeededTemplatesNameOnlyTiersTest` holds the rule over the latest version of all five graphs: every node model and
per-iteration model is a tier, and no prompt names a Claude model.

## Rejected alternatives

- **A neutral alias table** (`opus` means `deep`, `sonnet` means `fast`, resolved before the adapter). It would put
  vendor vocabulary into neutral code, which is what the tiers exist to keep out, and it would still have to be edited
  for every new vendor model name.
- **Landing tiers before project images rebuild.** A project image built before the runtime split has an entrypoint that
  passes the model straight to `--model`, so `deep` would reach the CLI as a model name and fail. The tiers land after
  the images carrying the adapter's mapping.
- **Re-seeding the existing versions in place.** A stored version is never rewritten, and a run's snapshot is frozen;
  editing it would leave frozen runs and fresh ones disagreeing about the same version number.
