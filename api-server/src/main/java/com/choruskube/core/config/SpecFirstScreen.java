package com.choruskube.core.config;

/**
 * The first screen every spec and every story plan opens with. Changing this text means bumping the
 * templates that embed it: Feature Development (`BaseFeatureDevSeeder.CURRENT_VERSION`) for
 * {@link #AT_A_GLANCE}, Story Run (`BaseStoryRunSeeder.VERSION`) for {@link #PLAN_AT_A_GLANCE}, and
 * both for the opening they share.
 */
final class SpecFirstScreen {

    private SpecFirstScreen() {}

    private static final String OPENING = """
            ## At a glance

            The first screen your reviewer reads, and for most of them the only one. It
            holds what they decide at this gate: is the change worth building, and is its
            shape right. Everything after it is detail for whoever builds or audits the
            change. Each line below appears only when it has something to say: never write
            a line as "None".

            **What & why** — one line: the idea, not the mechanism.

            Then one mermaid `flowchart`: the Context diagram redrawn as it works after the
            change, keeping its node ids and their order, so the reader sees today and the
            change in one picture. Mark each difference twice, in its shape and by its
            class, never with a color — the viewer colors each class in its own theme.

            - Added: an edge drawn `==>`; a node with `classDef added stroke-width:3px`.
            - Removed: an edge drawn `-.->`; a node with
              `classDef removed stroke-dasharray:5 5`.
            - Changed: an edge or node that keeps its shape and says the change in its
              label, with `classDef changed stroke-width:2px`.

            Give an edge its class through an edge id: `A e1@==> B`, then `class e1 added`.
            Use only these three classes.

            Number each fix ①, ②, ③ where it sits, with the number of the flaw it closes in
            Context, and number each open question where it bites. Under the diagram, give
            each number one line: the flaw, an arrow and the fix (`① <flaw> → <fix>`), or
            the open question.

            **Adds** — what the change adds to maintain, counted: services, tables, config
            keys, endpoints, dependencies. "Nothing new" is a valid answer.

            """;

    static final String AT_A_GLANCE = OPENING + """
            **Needs you** — one line per decision only the human can make, each a Caveat
            tagged "Needs human decision", at the number of the open question it answers
            on the diagram: the question, the options, and the default that approving
            accepts, as `② <question> — A / B; approving accepts A (Caveat: <title>)`.
            With none, write "Nothing — my calls are below".

            **My calls** — each Technical Decision in one line: "X over Y — because Z".

            **Not doing** — each Caveat you accepted or left as Future work, in one line
            with its reason.

            The block fits one screen; when it does not, the change is likely several
            changes. Its numbers are the ones Context uses, and a Caveat that answers a
            flaw or an open question names that number, so a number means one thing
            everywhere in the spec.
            """;

    static final String PLAN_AT_A_GLANCE = OPENING + """
            **Needs you** — one line per decision only the human can make, each also under
            Risks, at the number of the open question it answers on the diagram: the
            question, the options, and the default that approving accepts, as
            `② <question> — A / B; approving accepts A`. With none, write
            "Nothing — my calls are below".

            **My calls** — each fork the plan settles, in one line: "X over Y — because Z".

            **Not doing** — each part of the Story request the plan leaves out on purpose,
            in one line with its reason. Dropped Tasks keep their own section.

            The block fits one screen; when it does not, the Story is likely several
            Stories. Its numbers are the ones Context uses, so a number means one thing
            everywhere in the plan.
            """;
}
