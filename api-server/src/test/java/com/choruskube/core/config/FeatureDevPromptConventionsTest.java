package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.config.DeliveryPrompts.SpecSource;
import com.choruskube.core.service.GateDriftCheckService;
import java.lang.reflect.Field;
import org.junit.jupiter.api.Test;

/**
 * The prompts are the only place these conventions reach an agent that has not read
 * CLAUDE.md yet, so a missing clause is silent — the agent simply behaves the old way.
 */
class FeatureDevPromptConventionsTest {

    private static String promptField(String name) throws Exception {
        return switch (name) {
            case "IMPLEMENT_PROMPT" -> DeliveryPrompts.implement(SpecSource.FEATURE_DEVELOPMENT);
            case "CODE_REVIEW_PROMPT" -> DeliveryPrompts.codeReview(SpecSource.FEATURE_DEVELOPMENT);
            default -> {
                Field f = BaseFeatureDevSeeder.class.getDeclaredField(name);
                f.setAccessible(true);
                yield (String) f.get(null);
            }
        };
    }

    @Test
    void implementPromptDefersToRepoConventions() throws Exception {
        assertThat(promptField("IMPLEMENT_PROMPT"))
                .contains("read that repo's CLAUDE.md or AGENTS.md")
                .contains("Its conventions override these instructions");
    }

    @Test
    void codeReviewPromptDefersToRepoConventions() throws Exception {
        assertThat(promptField("CODE_REVIEW_PROMPT")).contains("read that repo's CLAUDE.md or AGENTS.md");
    }

    @Test
    void implementPromptBoundsDecisionFilesToOnePerRun() throws Exception {
        assertThat(promptField("IMPLEMENT_PROMPT")).contains("exactly one").contains("never create a second one");
    }

    @Test
    void implementPromptRoutesSpecSectionsByMutability() throws Exception {
        String p = promptField("IMPLEMENT_PROMPT");
        assertThat(p).contains("docs/decisions/").contains("ARCHITECTURE.md");
        assertThat(p).contains("Technical Decisions -> docs/decisions/");
        assertThat(p)
                .as("architecture must merge in place, or docs/ grows once per run")
                .contains("rewritten in place");
        assertThat(p)
                .as("a decision graduates on demand, not in bulk")
                .contains("only when something in this repo cites it");
    }

    @Test
    void implementPromptRoutesFutureWorkOnlyThroughTheProposal() throws Exception {
        String collapsed = promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("a hand-filed issue has no Task, never closes, and duplicates the Task's own issue")
                .contains("Never file a GitHub issue for one yourself")
                .doesNotContain("A direct GitHub issue is still the right tool")
                .doesNotContain("prefer this over creating a GitHub issue yourself");
        assertThat(collapsed)
                .as("a proposed Task's text lands verbatim in an issue in a possibly PUBLIC repo")
                .contains("become a GitHub issue in the repo it is about")
                .contains("visibility");
    }

    @Test
    void implementPromptWritesUpTheSpecsProposalAndMarksAdditions() throws Exception {
        String collapsed = promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("an Implement-originated entry reaches the human unmarked and unreviewed")
                .contains("placed as its \"Proposed as\" line says, and nothing else")
                .contains("Origin: approved with the spec")
                .contains("Origin: added during implementation")
                .contains("(found during implementation)");
    }

    @Test
    void codeReviewRebuildsAndReinstallsTheProposal() throws Exception {
        String collapsed = promptField("CODE_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("an iteration that skips the install hands Final Approval Implement's unreviewed copy")
                .contains("## Roadmap proposal")
                .contains("start from Implement's copy")
                .contains("Never start from your own earlier copy")
                .contains("propose-roadmap --file")
                .contains("in EVERY iteration");
        assertThat(collapsed)
                .as("a proposed Task's text lands verbatim in an issue in a possibly PUBLIC repo")
                .contains("PUBLIC repo");
    }

    @Test
    void codeReviewInstallsAnEmptyProposalInsteadOfSkipping() throws Exception {
        String collapsed = promptField("CODE_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("skipping the install when every entry was removed lets Implement's removed entries reach the gate")
                .contains("install your result even when it is empty")
                .contains("{\"epics\": []}")
                .doesNotContain("whose result is non-empty");
    }

    @Test
    void implementWithdrawsByInstallingAnEmptyProposal() throws Exception {
        String collapsed = promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("a deleted file lets the gate fall back to an older copy")
                .contains("To withdraw it, install an empty proposal")
                .doesNotContain("deleting that file withdraws it");
    }

    @Test
    void codeReviewEditLogIsCumulative() throws Exception {
        String collapsed = promptField("CODE_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("a per-iteration log forgets earlier removals once Implement re-submits its own copy")
                .contains("lists every edit relative to Implement's copy, including the ones you re-applied")
                .contains("only when your installed copy equals Implement's");
    }

    @Test
    void everyPromptThatJudgesADeferralCarriesTheCriteria() throws Exception {
        for (String name : new String[] {"SPEC_REVIEW_PROMPT", "IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            String collapsed = promptField(name).replaceAll("\\s+", " ");
            assertThat(collapsed)
                    .as("%s judges deferrals; without the criteria it invents one, e.g. size", name)
                    .contains("its own design decision with real alternatives")
                    .contains("one that can run now")
                    .contains("Size alone is never one")
                    .contains("is never a Task")
                    .contains("prefer the triggering Task's Epic");
        }
    }

    @Test
    void implementPromptRepairsReferencesLeftDanglingByGraduation() throws Exception {
        assertThat(promptField("IMPLEMENT_PROMPT"))
                .as("graduating some decisions and not others is what strands a reference")
                .contains("Resolve or delete every such reference");
    }

    @Test
    void specPromptRequiresPerRepoSplit() throws Exception {
        assertThat(promptField("SPEC_AND_PLAN_PROMPT")).contains("per-repo").contains("privacy");
    }

    @Test
    void specPromptDefaultsGapsIntoTheRun() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("without an in-scope default, finishable work is deferred into a follow-up run")
                .contains("Every gap you find is in scope unless it is clearly not")
                .contains("Size alone is never a reason to defer")
                .contains("name exactly what to change rather than deferring it");
    }

    @Test
    void specPromptSeparatesOutOfScopeFromDeferral() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("out-of-scope work tagged Future work becomes a Task that Autopilot runs")
                .contains("An Accepted caveat creates nothing")
                .contains("its own design decision with real alternatives")
                .contains("a contract, schema or component this change does not otherwise touch")
                .contains("an investigation or measurement, one that can run now")
                .contains("Most runs defer nothing");
    }

    @Test
    void specPromptTurnsWorkConditionsIntoDependenciesAndEventsIntoAccepted() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("a Task standing for an event starts at once and invents work")
                .contains("ask whether a run could do X and finish it")
                .contains("Future work that depends on X")
                .contains("X is an event");
    }

    @Test
    void specPromptProposesFollowUpsWithoutWritingTheRoadmapDocument() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("the human approves follow-ups with the spec; Implement writes the document")
                .contains("**Proposed as:**")
                .contains("Do not run propose-roadmap yourself");
    }

    @Test
    void specReviewEnforcesTheDeferralBar() throws Exception {
        String collapsed = promptField("SPEC_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("a reviewer that flags absorbed gaps as scope creep pushes the drafter back to deferring")
                .contains("closes a gap this change creates or exposes is justified, not scope creep")
                .contains("names no deferral criterion");
    }

    @Test
    void specPromptDrawsTheMechanismBeforeAndAfter() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("without paired numbers, a flaw can go unanswered or a fix arrive with no need shown")
                .contains("Mark each flaw where it sits on the diagram")
                .contains("with the number of the flaw it closes in Context")
                .contains("Every flaw has a fix, or a Caveat")
                .as("where the theme's colors never load, the stroke is the only cue that an edge changed")
                .contains("an edge drawn `-.->`")
                .as("two independently laid-out diagrams cannot be compared by eye")
                .contains("keeping its node ids and their order")
                .as("paraphrasing components the reviewer knows by name costs precision and length")
                .contains("named as the codebase names them")
                .doesNotContain("strip every component, class, endpoint and table name")
                .as("an empty pattern slot filled with a sentence is padding")
                .contains("never write that none fits");
    }

    @Test
    void manualOperationsListsOnlyActions() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("rows with nothing to do bury the few steps an operator must take")
                .contains("give a row only to one that needs an action")
                .doesNotContain("Even rows that are identical across environments should appear")
                .as("without the checked line, a missing row reads the same as a forgotten one")
                .contains("Checked, nothing needed");
    }

    @Test
    void prBodyMirrorsTheSpecAndOmitsWhatIsEmpty() throws Exception {
        for (String name : new String[] {"IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            String collapsed = promptField(name).replaceAll("\\s+", " ");
            assertThat(collapsed)
                    .as("%s: the PR body follows the spec's opening so the reviewer sees one picture", name)
                    .contains("## At a glance")
                    .contains("## How verified")
                    .contains("## You must")
                    .contains("## Approach")
                    .contains("## Where to review")
                    .as("%s: a fix-line summary plus a changelog retells the change twice", name)
                    .contains("no changelog")
                    .as("%s: a 'nothing to do' operator section is noise", name)
                    .doesNotContain("No manual operations required for this change")
                    .as("%s: Accepted caveats have no other durable home once the spec is gone", name)
                    .contains("<details><summary>Known limitations (N)</summary>")
                    .as("%s: caveats compare on the same attributes, so they scan as a table", name)
                    .contains("| Caveat | Disposition | Why |")
                    .as("%s: a pipe or code span inside a cell breaks the table", name)
                    .contains("no code or pipe characters");
        }
        assertThat(promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " "))
                .as("in a public PR, a gap in the numbers hints at work in a repo it must not reveal")
                .contains("Renumber from ① with no gaps");
    }

    @Test
    void runtimeFlowDrawsTheEndStateWithoutRedrawingAtAGlance() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("Runtime Flow is the only diagram that merges into ARCHITECTURE.md, so it stays required")
                .contains("REQUIRED, not optional. It is the one diagram that outlives the run")
                .as("a flaw number in ARCHITECTURE.md points at a spec the reader cannot open")
                .contains("carry none of its flaw numbers")
                .contains("never redraw the At a glance diagram");
    }

    @Test
    void specPromptLetsMarkdownCarryTheShapeOfTheContent() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("paragraph after paragraph of prose hides lists, comparisons and steps a reviewer scans for")
                .contains("let markdown carry the structure the content already has")
                .contains("a table holds items compared across the same attributes")
                .contains("> [!WARNING]")
                .as("bullets drop the connectives that carry a chain of reasoning")
                .contains("Keep prose where the sentences form a chain of reasoning")
                .as("a fact told once per section reads as verbosity, however it is formatted")
                .contains("State each fact once");
    }

    @Test
    void specPromptRecordsEachDecisionAsAnOptionTable() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .contains("| Option | Gives us | Costs us |")
                .contains("**Decided by:**")
                .as("a one-option table is a description posing as a decision")
                .contains("One row per viable option, at least two")
                .contains("A choice with only one viable option is not a decision");
    }

    @Test
    void specPromptLinksExistingRoadmapItemsToTheirAppPages() throws Exception {
        String collapsed = promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .contains("/roadmap/epics/<epicId>")
                .contains("/roadmap/epics/<epicId>/stories/<storyId>")
                .contains("/tasks/<taskId>")
                .as("an unnamed 'other ticket' leaves the reviewer unable to check the work is covered")
                .contains("Never write \"handled separately\" or \"tracked elsewhere\" without saying where");
        assertThat(promptField("SPEC_REVIEW_PROMPT").replaceAll("\\s+", " ")).contains("must link that ticket");
    }

    @Test
    void appLinksBecomePlainTitlesWhenTextLeavesTheApp() throws Exception {
        for (String name : new String[] {"IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name).replaceAll("\\s+", " "))
                    .as("%s: a root-relative app path in a PR body or issue resolves against github.com", name)
                    .contains("app link")
                    .contains("as its plain title");
        }
        assertThat(promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " "))
                .as("the proposal anchors existing items by id, which the spec now carries only inside links")
                .contains("the last segment of that link");
    }

    @Test
    void noPromptCitesTheSpecBySectionNumber() throws Exception {
        for (String name :
                new String[] {"SPEC_AND_PLAN_PROMPT", "SPEC_REVIEW_PROMPT", "IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name))
                    .as("%s: a stale section number silently routes the wrong section into PR bodies", name)
                    .doesNotContainPattern("§\\s*[0-9]");
        }
    }

    @Test
    void implementPromptNumbersDecisionFilesByTheirUtcWriteDate() throws Exception {
        String collapsed = promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("NN orders the entries written on one date; the landing date is unknown when writing")
                .contains("docs/decisions/YYYY-MM-DD---NN-<slug>.md")
                .contains("Date it by the UTC date you write it")
                .contains("the next free number for that date on the base branch (`01` if there is none)")
                .doesNotContain("docs/decisions/YYYY-MM-DD-<slug>.md");
        assertThat(collapsed)
                .as("two branches can take the same number, and git merges both files silently")
                .contains("if it already holds an entry with your date and number, keep that one")
                .contains("with `git mv`, and update every reference to its old filename");
    }

    @Test
    void implementPromptPutsAStatusLineInEveryGraduatedEntry() throws Exception {
        // Marking a superseded entry is not enough on its own: a run that supersedes
        // nothing must still write its status line, or the supersession check has
        // nothing to read.
        assertThat(promptField("IMPLEMENT_PROMPT"))
                .contains("Directly under the entry's title")
                .contains("`**Status:** current`");
        assertThat(promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " "))
                .as("an index every run appends a row to conflicts between any two open pull requests")
                .contains("Keep no index of entries")
                .doesNotContain("its own row")
                .doesNotContain("newest last");
    }

    @Test
    void implementPromptKeepsGraduatedEntriesImmutable() throws Exception {
        assertThat(promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " "))
                .as("a reversal adds an entry and rewrites the old one's status line; it never edits its body")
                .contains("do not edit its body")
                .contains("rewrite only the old entry's status line")
                .contains("superseded by");
    }

    @Test
    void implementPromptDocumentsTheRoadmapProposalContract() throws Exception {
        String p = promptField("IMPLEMENT_PROMPT");
        assertThat(p)
                .contains("propose-roadmap")
                .contains("existingId")
                .contains("roadmap_candidates.json")
                .contains("Do not anchor a new Story or Task under any other existing Epic")
                .contains("/workspace/in/implement/roadmap_candidates.json");
    }

    @Test
    void implementPromptNoLongerOffersARoadmapItemAsAFutureWorkHome() throws Exception {
        String collapsed = promptField("IMPLEMENT_PROMPT").replaceAll("\\s+", " ");
        assertThat(collapsed).doesNotContain("A roadmap item is an acceptable home");
    }

    @Test
    void proposingDeferredWorkSectionHasNoUnknownPlaceholders() throws Exception {
        String p = promptField("IMPLEMENT_PROMPT");
        int start = p.indexOf("## Proposing deferred work to the roadmap");
        int end = p.indexOf("## Opening and updating pull requests");
        assertThat(start).isGreaterThanOrEqualTo(0);
        assertThat(end).isGreaterThan(start);
        String section = p.substring(start, end);
        assertThat(section).doesNotContainPattern("\\{[a-zA-Z_][a-zA-Z0-9_.]*\\}");
    }

    /**
     * BaseFeatureDevSeeder is exempt from scripts/check-comment-refs.sh as a whole file, because
     * its prompt strings define the spec format the ordinals belong to. This test is the only
     * thing standing in for the guard inside that exemption, so it checks the shapes a citation
     * actually takes rather than one of them.
     */
    @Test
    void pushesUseALease() throws Exception {
        for (String name : new String[] {"IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name)).as(name).contains("git push --force-with-lease origin HEAD");
        }
        assertThat(promptField("CODE_REVIEW_PROMPT").replaceAll("\\s+", " "))
                .as("a rebased branch rejects a plain push")
                .doesNotContain("git push origin HEAD");
    }

    @Test
    void branchNodesReadTheRebaseStatus() throws Exception {
        for (String name : new String[] {"IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name)).as(name).contains("/workspace/in/rebase_status.md");
        }
    }

    @Test
    void codeReviewMayQuestionTheSpecOnlyForWhatMerged() throws Exception {
        String prompt = promptField("CODE_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(prompt)
                .doesNotContain("do not propose discarding it")
                .doesNotContain("Do NOT propose to discard the spec")
                .contains("do not re-litigate its design choices")
                .contains("main moved and a merged run changed what the spec relies on");
    }

    @Test
    void specReviewKnowsARecheckApprovalReappliesUnseen() throws Exception {
        String prompt = promptField("SPEC_REVIEW_PROMPT").replaceAll("\\s+", " ");
        assertThat(prompt)
                .as("the gate re-applies the held approval to a revised spec, so Spec Review must not widen it")
                .contains("`" + GateDriftCheckService.GUIDANCE_HEADING + "`")
                .contains("re-applied to whatever you approve without a human seeing it again")
                .contains("Change only what reconciling the spec with what merged requires");
    }

    @Test
    void bothReviewsEscalateDriftFromWhatMerged() throws Exception {
        for (String name : new String[] {"SPEC_REVIEW_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name).replaceAll("\\s+", " "))
                    .as(name)
                    .contains("reverse a decision a merged run made");
        }
    }

    @Test
    void noPromptCitesAPastRunsSpec() throws Exception {
        for (String name :
                new String[] {"SPEC_AND_PLAN_PROMPT", "SPEC_REVIEW_PROMPT", "IMPLEMENT_PROMPT", "CODE_REVIEW_PROMPT"}) {
            assertThat(promptField(name))
                    .as("%s must not cite a past run's spec", name)
                    .doesNotContain("in the spec)")
                    .doesNotContain("see the spec")
                    .doesNotContain("the spec's Caveat")
                    .doesNotContain("see Decision");
        }
    }

    @Test
    void specOpensPartOneWithTheFirstScreen() throws Exception {
        String p = promptField("SPEC_AND_PLAN_PROMPT");
        int glance = p.indexOf("\n## At a glance\n");
        int context = p.indexOf("\n## 1. Context\n");
        assertThat(p).contains(SpecFirstScreen.AT_A_GLANCE);
        assertThat(glance).isNotNegative();
        assertThat(context).isNotNegative();
        assertThat(glance).isLessThan(context);
    }

    @Test
    void specKeepsOneDiagramAboveTheFold() throws Exception {
        String p = promptField("SPEC_AND_PLAN_PROMPT");
        assertThat(p).doesNotContain("Redraw the Context diagram as it works after the change");
        assertThat(p.replaceAll("\\s+", " ")).contains("At a glance and Context each hold one flowchart");
    }

    @Test
    void specReviewChecksTheFirstScreen() throws Exception {
        assertThat(promptField("SPEC_REVIEW_PROMPT").replaceAll("\\s+", " "))
                .contains("an unnumbered")
                .contains("At a glance and Context each holding one flowchart")
                .as("a check appended to another item is skimmed with it")
                .contains("12. **First screen**: `## At a glance` fits one screen")
                .contains("each Needs you line answers a Caveat tagged \"Needs human decision\"")
                .doesNotContain("Needs you lists only Caveats")
                .contains("never a color");
    }

    @Test
    void specApproachLeavesTheDiagramToAtAGlanceAndPairsItsNumbersWithContext() throws Exception {
        String p = promptField("SPEC_AND_PLAN_PROMPT");
        int start = p.indexOf("\n## 2. Approach\n");
        int end = p.indexOf("\n## 3. Architecture\n");
        assertThat(start).isNotNegative();
        assertThat(end).isGreaterThan(start);
        assertThat(p.substring(start, end).replaceAll("\\s+", " "))
                .as("At a glance holds the after-picture; a diagram here is a second one")
                .startsWith(" ## 2. Approach The At a glance diagram shows the change.")
                .doesNotContain("mermaid")
                .doesNotContain("flowchart")
                .as("a fix numbered against nothing in Context answers a need nobody was shown")
                .contains("The numbers pair Context with At a glance.");
    }

    @Test
    void retellRuleCoversOnlyTheNumberedLines() throws Exception {
        assertThat(promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " "))
                .contains("The diagrams carry the mechanism, so the numbered lines under them do not retell it.");
        assertThat(promptField("SPEC_REVIEW_PROMPT").replaceAll("\\s+", " "))
                .as("read as every line under a diagram, it flags At a glance's Adds and Needs you lines")
                .contains("A numbered line under a diagram does not retell it.")
                .doesNotContain("The lines under each diagram do not retell it.");
    }

    @Test
    void noSpecWordingFromBeforeTheFirstScreenSurvives() throws Exception {
        for (String name : new String[] {"SPEC_AND_PLAN_PROMPT", "SPEC_REVIEW_PROMPT"}) {
            assertThat(promptField(name).replaceAll("\\s+", " "))
                    .as("%s: At a glance took the Approach diagram's place", name)
                    .doesNotContain("redraw the Approach diagram")
                    .doesNotContain("redraws the Approach diagram")
                    .doesNotContain("two diagrams")
                    .doesNotContain("Redraw the Context diagram")
                    .doesNotContain("Context and Approach each holding one flowchart")
                    .doesNotContain("Approach redraws the same nodes")
                    .as("%s: At a glance sits above Context, so no solution comes after Context", name)
                    .doesNotContain("before any solution")
                    .doesNotContain("No solution yet");
        }
    }

    @Test
    void specContextLeavesTheFixToTheFirstScreen() throws Exception {
        assertThat(promptField("SPEC_AND_PLAN_PROMPT").replaceAll("\\s+", " "))
                .as("At a glance sits above Context, so Context cannot come before any solution")
                .doesNotContain("before any solution appears")
                .doesNotContain("No solution yet")
                .contains("it does not propose the fix — At a glance and Approach do");
    }
}
