package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

class RetiredRoutesTest extends SharedContextTest {
    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping mapping;

    private Set<String> routes() {
        return mapping.getHandlerMethods().keySet().stream()
                .flatMap(info -> info.getMethodsCondition().getMethods().stream()
                        .flatMap(m -> info.getPatternValues().stream().map(p -> m.name() + " " + p)))
                .collect(Collectors.toSet());
    }

    @Test
    void theRouteTableIsRead() {
        assertThat(routes()).contains("GET /api/v1/stories/{id}");
    }

    @Test
    void agentTaskStatusRouteIsGone() {
        assertThat(routes())
                .doesNotContain("PATCH /internal/runs/{runId}/node-executions/{nodeExecId}/tasks/{taskId}/status");
    }
}
