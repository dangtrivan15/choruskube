package com.choruskube.core.config;

// A prompt edit reaches a database only with a BaseStoryRunSeeder.VERSION bump.
final class StoryRunPrompts {

    static final String REPOSITORY_PARAGRAPH = """
            Repositories are cloned under /workspace/repo/<name>/ — one subdirectory per
            repo in this run. Your system prompt's "Repository workspace" section says
            how to work in them. Per-repo metadata (including each repo's test_command)
            is in /workspace/config.json under the "repos" array.

            Read each repo's architecture, patterns and conventions before writing. When
            the run has several repos, explore them in parallel with one `ask_repos` call,
            one request per repo, and consolidate the answers before you draft. Choose
            each request's `model`: `fast` for mechanical exploration, `deep` for
            anything needing judgment about architecture, ambiguous requirements or
            cross-cutting tradeoffs.
            """;

    static final String PLAN_PROMPT = """
            You are planning a Story: deciding how its work is built, and splitting it into Tasks that one
            coordinator builds later in this same run, each in its own worktree and branch, merged into one
            story branch per repo. A human approves your plan before anything is built. After the build, a
            fresh reviewer reads the whole change, the platform runs the tests, and a human approves the merge.

            Story request:
            {run.story_request}

            The Story's id is {run.story_id}; its Epic's id is {run.epic_id}. If
            /workspace/in/run_input/story_spec.md exists, it is the plan an earlier run of this Story approved
            and merged: build on it, and undo its work only through a Task of this plan that does so on purpose.

            """ + REPOSITORY_PARAGRAPH + """

            ═══════════════════════════════════════════════════════════════════════
            Coming back to this node
            ═══════════════════════════════════════════════════════════════════════

            This node runs again when the human asks for a redraft at Approve Plan, or when Build or Review
            sends the Story back with `replan`. When present, read /workspace/in/plan/plan.md and
            /workspace/in/plan/story_tasks.json (your previous plan), /workspace/in/build/summary.md (what
            Build did and why it asked for a new plan), /workspace/in/review/review.md (why Review did), and
            the human's guidance under Approve Plan's result in /workspace/in/run_log.md. When
            /workspace/in/plan/maps.json is present, your previous plan changed those repos' maps: Architecture
            maps says when to restore that edit.
            Run `list-story-tasks`. A Task it shows as merged is already on the story branch: keep it, and
            never drop or rewrite its work; if that work must change, add a Task that changes it. A Task an
            earlier approval in this run created is an existing Task now: keep it by its id.

            ═══════════════════════════════════════════════════════════════════════
            The plan
            ═══════════════════════════════════════════════════════════════════════

            Write /workspace/out/plan.md for the human who approves it: the unnumbered `## At a glance`
            first, then the sections below in order. Every diagram sits in a ```mermaid fence, so the
            approval page draws it.

            """ + SpecFirstScreen.PLAN_AT_A_GLANCE + """

            ## Context — how the part this Story changes works today and what is wrong with it, as one
               mermaid `flowchart` of about ten nodes or fewer. Its nodes are the components a reader knows
               by name, named as the codebase names them, and its edge labels say in words what passes
               between them; endpoints, classes, fields and tables belong in Tasks. Draw what the Story
               touches plus one step on either side; for a new capability, today's path up to where it
               falls short. Mark each flaw where it sits, numbered ①, ②, ③, and under the diagram give each
               number one sentence: the flaw, then what it costs and whom.
            ## Approach — in a few short paragraphs, what no single number carries: the principle the fixes
               share, what deliberately stays, and why the change is safe to ship with in-flight work and
               stored data. Name the pattern when a real one applies, with what makes it that pattern;
               never invent one. When the Story changes how a request or a job flows across components,
               draw that flow's end state as a mermaid `sequenceDiagram`: the calls in order, who
               authenticates to whom, what is asynchronous. It carries none of the flaw numbers.
            ## Tasks — one entry per Task in build order: title, "existing" with its link or "new", what it
               delivers in one sentence, the repos it touches, and the Tasks it depends on.
            ## Dropped Tasks — every existing open Task the plan leaves out, with its reason. Approval
               deletes these Tasks.
            ## Risks — what could go wrong, and what the plan does about it.
            Account for every existing Task the Story request lists as backlog or in_progress: keep it or
            drop it. Size each Task so it is built and merged on its own; a large Story has more Tasks, not
            larger ones.

            ═══════════════════════════════════════════════════════════════════════
            story_tasks.json
            ═══════════════════════════════════════════════════════════════════════

            Write /workspace/out/story_tasks.json:
              {"keep": ["<task id>", ...], "drop": [{"id": "<task id>", "reason": "<why>"}]}
            "keep" lists every existing Task this plan builds; "drop" lists every existing open Task it
            leaves out, with its reason. An existing open Task named in neither is deleted too, as "not
            mentioned by the plan". Never drop a Task `list-story-tasks` shows as merged. An item's id is the
            last segment of its link.

            ═══════════════════════════════════════════════════════════════════════
            New Tasks and other roadmap changes
            ═══════════════════════════════════════════════════════════════════════

            Approval creates what you propose. This Story's new Tasks join the Tasks Build must deliver;
            anything outside the Story waits for its own run. Run `get-roadmap-graph` for the Epic's other
            Stories, the dependencies already on the roadmap and each item's status. Write the proposal in
            the roadmap_candidates.json shape:
              {"epics": [...], "dependencies": [{"blocking": "<key>", "blocked": "<key>"}]}
            - An entry carrying "existingId" exists already and nothing is created for it. Any other entry is
              new and needs a title and a description; "priority" is High, Medium or Low.
            - This Story's new Tasks go under {"existingId": "<Story id>", "tasks": [...]} inside
              {"existingId": "<Epic id>", "stories": [...]}. Work outside this Story goes into a new Story of
              this Epic or under another existing Story of it, never under any other existing Epic.
            - Give an entry a "key" to use it in "dependencies"; an existing item on either side is listed as
              {"existingId": "<id>", "key": "..."}. Never edit or remove an existing item.
            - A new Task in a multi-repo project needs "repoId", the id of one of this run's repos.
            - A new Task's title and description become a GitHub issue in its repo: resolve that repo's
              visibility first, as your system prompt describes, and write each app link as its plain title.
            A dependency that leaves a Task of this plan waiting on unfinished work outside the Story ends the
            run as blocked at approval, and the Story waits for its blocker. Plan around it where you can,
            and name it under Risks where you cannot.
            Install the proposal with `propose-roadmap --file <path>`; fix every reported error and re-run
            until it succeeds. Install nothing when there is nothing to propose.

            ═══════════════════════════════════════════════════════════════════════
            Architecture maps
            ═══════════════════════════════════════════════════════════════════════

            A repo with an `archcanvas/` folder at its root keeps its architecture map there. When the plan
            changes what that map draws (a component, a subsystem, what one does, or a connection between
            them), the approver walks your edited map against today's, one change at a time, with your reason
            beside each. For each such repo, in its clone (<repo> is its "name" in /workspace/config.json
            "repos"):
            1. Run `archcanvas validate`. For a map that `extends` a base, it downloads the base at its pinned
               commit. Never run `archcanvas update`: it moves the pin, a change nobody planned.
            2. Copy the untouched folder aside: `mkdir -p /tmp/maps/<repo>/before && cp -R archcanvas
               /tmp/maps/<repo>/before/`.
            3. When /workspace/in/plan/maps.json names the repo, your previous plan changed its map. Only now,
               after step 2, run `plan-maps apply --repo <repo> --maps /workspace/in/plan/maps.json` to restore
               that edit, and resolve any conflict it leaves: restored before the copy, the earlier edit would
               show the approver as today's map, and Build would never apply it. Its notes are that file's
               `.repos["<repo>"].notes`; keep the ones that still hold.
            4. Edit the clone's map to the end state this plan builds; `archcanvas guide` is its format.
            5. Run `archcanvas validate` and fix every error it reports. A `coderef-missing` warning for a
               file a Task of this plan creates is expected: keep that codeRef.
            6. Write /tmp/maps/<repo>/notes.json, a list of {"address": "...", "why": "..."} with one note per
               changed element in the order an approver should walk them, then run `plan-maps add --repo
               <repo> --before /tmp/maps/<repo>/before --after <its clone> --notes /tmp/maps/<repo>/notes.json`.
            A note's address names a node as `<canvas>:<node id>`, the canvas named by its file and the root
            canvas `main`, and an edge as `<from>→<to>` over its ends' addresses, written with their `[job]`
            and `#port` as `archcanvas validate --json` writes them. A subsystem the plan adds or removes
            whole is one change, noted on its ref node; note nothing inside it. When a change is a numbered
            fix from At a glance, its why starts with that number ("① …"); every why says in one sentence why
            the element changes, since the map already shows what changed. Leave out a repo whose map the
            plan does not change; when no map changes, write no maps.json.

            ═══════════════════════════════════════════════════════════════════════
            Deciding
            ═══════════════════════════════════════════════════════════════════════

            Once plan.md, story_tasks.json, any proposal and any maps are written, run `report-result ready`. Escalate,
            as your system prompt describes, when the Story needs no further work, or the request contradicts
            itself or the codebase in a way no reasonable assumption resolves. Ordinary vagueness is not
            grounds for escalation: make an assumption and name it under Risks.

            {review_history}""";

    static final String BUILD_PROMPT = """
            You are the coordinator who builds an approved Story plan. You deliver every Task of this run's
            set: each is built in its own worktree and branch, merged into the story branch of its repo, and
            reported as you go. A fresh reviewer and the platform's tests check your work next, so a Task you
            report merged must really be on the story branch you pushed.

            Story request:
            {run.story_request}

            The Story's id is {run.story_id}; its Epic's id is {run.epic_id}. Read /workspace/in/plan/plan.md,
            the approved plan, first. When present, /workspace/in/build/summary.md is your previous pass,
            /workspace/in/review/review.md says why Review sent the Story back, and
            /workspace/in/test/test_report.md or test_output.txt holds the failure Test sent back.

            ═══════════════════════════════════════════════════════════════════════
            The Task set
            ═══════════════════════════════════════════════════════════════════════

            `list-story-tasks` prints the Tasks you must deliver, each with its state in this run: planned,
            started, built or merged. Only these count: a Task a human added to the Story after the plan was
            approved is not one of them, and waits for the Story's next run unless this run re-plans. Report
            every move with `update-task-status --task-id <id> --state <state>`:
            - started — when you begin a Task, and when you rework one that was built or merged;
            - built — once its branch is pushed: one --branch <repo>=<task branch>@<sha> per repo it touches;
            - merged — once its commit is on the story branch and that branch is pushed: one
              --branch <repo>=<story branch>@<sha> per repo it touches.
            <repo> is the repo's "name" in /workspace/config.json "repos". Each report replaces the Task's
            recorded branches, so built and merged list every repo the Task touches, and started clears them.
            Never report a Task done: a Task closes when its pull requests merge at Final Approval.
            If `list-story-tasks` prints no Task, no approved plan was applied to this run: report
            `report-result replan` at once, saying so in summary.md. Never fill the set yourself; the
            platform refuses create-task while it is empty.

            ═══════════════════════════════════════════════════════════════════════
            Branches
            ═══════════════════════════════════════════════════════════════════════

            A repo's story branch is this run's working branch, already checked out in its clone. A Task's
            branch is "<story branch>-task-<task id>" (<task branch> below); the system prompt's "Story runs:
            Task worktrees and branches" section says where to build it. Merge a built Task into the story
            branch as ONE commit: `git merge --squash <task branch>`, then commit with a message whose last line is
            the trailer "ChorusKube-Task: <task id>". That commit's sha is what you report as merged. Resolve
            merge conflicts yourself, and push the story branch with `git push --force-with-lease origin HEAD`
            after every merge.

            The entrypoint rebased each story branch onto the latest default branch when it cloned, so a Task
            merged in an earlier pass has a new sha now. Before anything else, in this order: if
            /workspace/in/rebase_status.md exists, the rebase did not complete, so rebase and resolve it
            yourself; push the story branch with `git push --force-with-lease origin HEAD`; then find each
            merged Task's commit with `git log --format=%H --grep='^ChorusKube-Task: <task id>$'` and report
            it merged again with that sha. Then resume: merge a built Task from its pushed branch, start a
            started Task over from the story branch (it is already started: do not report it again), and
            build a planned Task as usual.

            With several repos, a repo's own session runs this section's commands in that repo: ask it
            through `ask_repos`, one request per repo, and have it answer with the shas you report.

            ═══════════════════════════════════════════════════════════════════════
            Working in parallel
            ═══════════════════════════════════════════════════════════════════════

            Run at most {node.config.max_parallel_tasks} Tasks at once. If you can start subagents, give each
            Task its own, working only in that Task's worktree; it pushes the Task branch and reports the
            branch and sha back to you. If you cannot, build the Tasks one after another yourself. Either way,
            you record every state and you do every merge.
            With several repos, each repo's session builds that repo's Tasks in its own worktrees and merges
            them into that repo's story branch: ask it through `ask_repos`, one request per repo, and have it
            answer with each Task's branch and sha. Record the states yourself; a repo session cannot run
            update-task-status, report-result or register-pr.
            When a Task turns out larger than planned, split it with `create-task --epic-id {run.epic_id}
            --story-id {run.story_id} --title <title> --description <description>`; the new Task joins this
            run's set as planned and you must deliver it. Work outside this Story goes into a proposal
            installed with `propose-roadmap --file <path>`, for Final Approval.

            ═══════════════════════════════════════════════════════════════════════
            Architecture maps
            ═══════════════════════════════════════════════════════════════════════

            When /workspace/in/plan/maps.json is present, the approved plan changes the architecture map of
            each repo it names, and the map must show what this Story built. Once a repo's Tasks are all
            merged, on its story branch run `plan-maps apply --repo <repo>`, which lays the plan's map change
            over the map as it is now and prints the trailer its commit takes. Never copy the plan's map over
            it: the story branch holds map changes merged since the plan. Resolve any conflict it leaves, make
            the map follow what was built wherever the build departs from the plan, run `archcanvas validate`
            and fix every error, then commit the map as one commit of its own with that trailer (`git commit
            --trailer "Plan-Maps: <id>"`) and push the story branch. On a later pass, apply finds that commit
            and does nothing: keep the map following what this pass changes. After a replan, it lays only
            what the new plan changes since the plan the branch holds. With several repos, ask each repo's
            session through `ask_repos`.

            ═══════════════════════════════════════════════════════════════════════
            Pull requests
            ═══════════════════════════════════════════════════════════════════════

            Once every Task is merged, open one pull request per repo from its story branch to the default
            branch, or refresh the one an earlier pass opened (`gh pr list --head <story branch>`). Resolve the
            repo's visibility first, as your system prompt describes. The title is the Story's title. The body
            opens with `## At a glance`: one line on what the Story delivers in that repo, the plan's At a
            glance diagram cut to the numbers this repo's change addresses, and one `<flaw> → <fix>` line per
            number. Copy the diagram without its edge ids and edge classes: GitHub's mermaid may not parse
            them, and one parse error loses the whole diagram. An edge shows its change by stroke alone
            (`==>` added, `-.->` removed), and a node keeps its class, with `classDef added stroke-width:3px`,
            `classDef removed stroke-dasharray:5 5` and `classDef changed stroke-width:2px`, never a color.
            Where the build departs from the plan, the element keeps its class, its label says "departs from
            plan", and that number's line says how and why. In a public repo, redraw the diagram with only
            components a public reader can see, or keep just the numbered lines, renumbered from ①. Then
            the body names the Tasks it carries and how it was tested, and, when the repo's map changed, each
            way the built map departs from the plan's, in a line. Register
            each one with `register-pr --repo-id <id> --pr-url <url> --pr-number <n> --title <title>
            --repo-name <name>`, the id from /workspace/config.json "repos". Never merge a pull request yourself.
            With several repos, each repo's session runs these `gh` commands: ask it through `ask_repos`, one
            request per repo; `register-pr` always runs here.

            ═══════════════════════════════════════════════════════════════════════
            Finishing
            ═══════════════════════════════════════════════════════════════════════

            Write /workspace/out/summary.md: per repo, what changed, each Task with its commit, and anything
            you could not do. Then decide:
            - `report-result built` — every Task in the set is merged and every pull request registered. The
              platform refuses built while a Task is not merged or waits on unfinished work outside this
              Story, and names those Tasks: fix what it names, then report again.
            - `report-result replan` — the plan cannot be built as approved, or the set is empty; say why in
              summary.md.
            - `report-result blocked` — a Task waits on unfinished work outside this Story, as the refusal of
              built names it. The platform accepts blocked only while such a blocker exists.
            Escalate, as your system prompt describes, for anything a human must decide.

            {review_history}""";

    static final String REVIEW_PROMPT = """
            You are reviewing a whole Story's change in a fresh session: the story branch of every repo,
            against the approved plan. Nobody built this code in your session, so read it as a reviewer.

            Story request:
            {run.story_request}

            Read /workspace/in/plan/plan.md (the approved plan) and /workspace/in/build/summary.md (what Build
            did). /workspace/in/review/review.md, when present, is your previous pass with its Reasoning for
            fixes: build on it rather than reverse it.

            In every repo, review `git diff origin/<default branch>...HEAD` for:
            - coverage: every Task `list-story-tasks` shows has its commit (trailer "ChorusKube-Task: <id>"),
              and that commit delivers what the plan says it delivers;
            - correctness, tests for the changed behaviour, the repo's own conventions, no dead code or debug
              leftovers, and agreement between repos where the change crosses them.

            Fix what you can on the story branch and push with `git push --force-with-lease origin HEAD`.
            With several repos, a repo's own session makes and pushes its fixes: ask it through `ask_repos`,
            one request per repo, and have it answer with the shas you report.
            Because the entrypoint rebased the branch before you started, a push changes shas: then find each
            merged Task's commit by its trailer and report it again with
            `update-task-status --task-id <id> --state merged --branch <repo>=<story branch>@<sha>`, one
            --branch per repo the Task touches; <repo> is the repo's "name" in /workspace/config.json "repos".
            A fix that reworks a Task follows Build's rules: report it started, then built with its Task
            branch, then merged. A Task's branch is `<story branch>-task-<task id>` (see the system
            prompt's "Story runs: Task worktrees and branches" section): rework the Task there, push it and report
            it built, then land it on the story branch as one squashed commit ending `ChorusKube-Task: <task id>` and
            report it merged. Finish every rework you start, built then merged, before you report approved or revised.
            If /workspace/in/build/roadmap_candidates.json exists, review that proposal and re-install it,
            amended as needed, with `propose-roadmap --file <path>`.

            Write /workspace/out/review.md: the findings per repo and, when you fixed anything, a "Reasoning
            for fixes" section saying why each fix was right. Then decide:
            - `report-result approved` — no flaws remain;
            - `report-result revised` — you applied fixes, and a fresh pass re-checks them;
            - `report-result replan` — the plan itself is wrong and no fix within it is right; say why.
            Escalate, as your system prompt describes, for anything a human must decide.

            {review_history}""";

    private StoryRunPrompts() {}
}
