package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.dto.ResolvedArtifactEntry;
import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.dto.StoryTaskPlan;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

/** {@link StoryTaskPlanResolver}: which producer's {@code story_tasks.json} a gate approves, and what reads as one. */
class StoryTaskPlanResolverTest {

    private ArtifactResolutionService artifactResolutionService;
    private ArtifactService artifactService;
    private NodeExecutionRepository nodeExecutionRepository;
    private StoryTaskPlanResolver resolver;

    private final UUID runId = UUID.randomUUID();
    private final UUID gateNodeId = UUID.randomUUID();
    private final UUID olderExecId = UUID.randomUUID();
    private final UUID newerExecId = UUID.randomUUID();
    private final UUID a = UUID.randomUUID();
    private final UUID b = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        artifactResolutionService = Mockito.mock(ArtifactResolutionService.class);
        artifactService = Mockito.mock(ArtifactService.class);
        nodeExecutionRepository = Mockito.mock(NodeExecutionRepository.class);
        resolver = new StoryTaskPlanResolver(
                artifactResolutionService, artifactService, new ObjectMapper(), nodeExecutionRepository);
    }

    /** Two producers, declared older first, so only a completion-time sort puts the newer one first. */
    private void twoProducers() {
        Mockito.when(artifactResolutionService.resolveRequiredArtifacts(gateNodeId, runId))
                .thenReturn(List.of(producer(olderExecId, "plan"), producer(newerExecId, "replan")));
        List<NodeExecution> execs = List.of(
                completed(olderExecId, Instant.parse("2026-12-12T10:00:00Z")),
                completed(newerExecId, Instant.parse("2026-12-12T11:00:00Z")));
        Mockito.when(nodeExecutionRepository.findAllById(Mockito.any())).thenReturn(execs);
    }

    private static ResolvedArtifactGroup producer(UUID execId, String label) {
        return new ResolvedArtifactGroup(
                execId,
                label,
                List.of(
                        new ResolvedArtifactEntry("plan.md", "The plan", true),
                        new ResolvedArtifactEntry("story_tasks.json", "Kept and dropped Tasks", true)));
    }

    private static NodeExecution completed(UUID id, Instant at) {
        NodeExecution exec = Mockito.mock(NodeExecution.class);
        Mockito.when(exec.getId()).thenReturn(id);
        Mockito.when(exec.getCompletedAt()).thenReturn(at);
        return exec;
    }

    private void content(UUID execId, String json) {
        Mockito.when(artifactService.getArtifactContent(runId, execId, "story_tasks.json"))
                .thenReturn(json);
    }

    private void missing(UUID execId) {
        Mockito.when(artifactService.getArtifactContent(runId, execId, "story_tasks.json"))
                .thenThrow(new NotFoundException("Artifact not found: story_tasks.json"));
    }

    private static String keeping(UUID id) {
        return "{\"keep\":[\"" + id + "\"],\"drop\":[]}";
    }

    @Test
    void newestProducerWins() {
        twoProducers();
        content(olderExecId, keeping(a));
        content(
                newerExecId,
                "{\"keep\":[\"" + b + "\"],\"drop\":[{\"id\":\"" + a + "\",\"reason\":\"folded into B\"}]}");

        assertThat(resolver.resolve(runId, gateNodeId))
                .contains(new StoryTaskPlan(List.of(b), List.of(new StoryTaskPlan.Drop(a, "folded into B"))));
    }

    @Test
    void aNewerProducerThatWroteNoFile_leavesTheOlderCopyCurrent() {
        twoProducers();
        content(olderExecId, keeping(a));
        missing(newerExecId);

        assertThat(resolver.resolve(runId, gateNodeId)).contains(new StoryTaskPlan(List.of(a), List.of()));
    }

    @Test
    void absent_isEmpty() {
        twoProducers();
        missing(olderExecId);
        missing(newerExecId);

        assertThat(resolver.resolve(runId, gateNodeId)).isEmpty();
    }

    @Test
    void aGateWithoutDeclarations_isEmpty() {
        Mockito.when(artifactResolutionService.resolveRequiredArtifacts(gateNodeId, runId))
                .thenReturn(null);

        assertThat(resolver.resolve(runId, gateNodeId)).isEmpty();
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void aProducerThatHasNotCompleted_isNotRead() {
        Mockito.when(artifactResolutionService.resolveRequiredArtifacts(gateNodeId, runId))
                .thenReturn(List.of(producer(null, "plan")));

        assertThat(resolver.resolve(runId, gateNodeId)).isEmpty();
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void notJson_throws() {
        twoProducers();
        content(olderExecId, keeping(a));
        content(newerExecId, "{not json");

        assertThatThrownBy(() -> resolver.resolve(runId, gateNodeId)).isInstanceOf(IllegalArgumentException.class);
    }

    /** A misread key would silently keep nothing, and approving deletes every open Task. */
    @Test
    void anUnknownKey_throws() {
        twoProducers();
        content(olderExecId, keeping(a));
        content(newerExecId, "{\"kept\":[\"" + a + "\"],\"keep\":[],\"drop\":[]}");

        assertThatThrownBy(() -> resolver.resolve(runId, gateNodeId)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void anythingButOneCompletePlan_throws() {
        twoProducers();
        for (String json : List.of(
                "{\"keep\":[]}",
                "{\"drop\":[]}",
                "{\"keep\":[null],\"drop\":[]}",
                "{\"keep\":[],\"drop\":[{\"reason\":\"why\"}]}",
                "{\"keep\":[],\"drop\":[{\"id\":\"" + a + "\"}]}",
                "{\"keep\":[\"not-a-uuid\"],\"drop\":[]}",
                "{\"keep\":[],\"drop\":[]} {}",
                "null")) {
            content(newerExecId, json);

            assertThatThrownBy(() -> resolver.resolve(runId, gateNodeId))
                    .as(json)
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void aStorageFailure_throws() {
        twoProducers();
        Mockito.when(artifactService.getArtifactContent(runId, newerExecId, "story_tasks.json"))
                .thenThrow(new RuntimeException("Failed to fetch artifact from object storage"));

        assertThatThrownBy(() -> resolver.resolve(runId, gateNodeId)).isInstanceOf(IllegalArgumentException.class);
    }
}
