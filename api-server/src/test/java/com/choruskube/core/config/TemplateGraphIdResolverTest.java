package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.config.e2e.E2eTemplateGraphIdResolver;
import org.junit.jupiter.api.Test;

class TemplateGraphIdResolverTest {

    @Test
    void defaultResolver_returnsTheGraphIdItWasGiven() {
        TemplateGraphIdResolver resolver = new DefaultTemplateGraphIdResolver();

        assertThat(resolver.resolve(GraphIds.FEATURE_DEVELOPMENT)).isEqualTo(GraphIds.FEATURE_DEVELOPMENT);
        assertThat(resolver.resolve(GraphIds.STORY_RUN)).isEqualTo(GraphIds.STORY_RUN);
    }

    @Test
    void e2eResolver_mapsServerStartedTemplatesToTheirMockCopies() {
        TemplateGraphIdResolver resolver = new E2eTemplateGraphIdResolver();

        assertThat(resolver.resolve(GraphIds.TASK_DELIVERY)).isEqualTo(GraphIds.TASK_DELIVERY);
        assertThat(resolver.resolve(GraphIds.STORY_RUN)).isEqualTo("e2e-story-run");
        assertThat(resolver.resolve(GraphIds.FEATURE_DEVELOPMENT)).isEqualTo(GraphIds.FEATURE_DEVELOPMENT);
    }
}
