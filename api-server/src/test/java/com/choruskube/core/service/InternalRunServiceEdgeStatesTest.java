package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.EdgeStateEntry;
import com.choruskube.core.dto.InternalEdgeStatesRequest;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/** The orchestrator's derived edge states are kept on the run and announced on its topic. */
@Transactional
class InternalRunServiceEdgeStatesTest extends SharedContextTest {

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private RunService runService;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private ObjectMapper objectMapper;

    @PersistenceContext
    private EntityManager entityManager;

    @MockitoBean
    private WorkflowClientRegistry workflowClientRegistry;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    private WorkflowRun run;

    @BeforeEach
    void setUp() {
        GraphTemplate template = new GraphTemplate();
        template.setName("Edge States Test Template");
        template.setGraphId("edge-states-test-" + UUID.randomUUID());
        template.setVersion(1);
        template = graphTemplateRepo.save(template);

        run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("choruskube-run-" + UUID.randomUUID());
        run = runRepo.saveAndFlush(run);
    }

    @Test
    void edgeStatesAreStoredAndAnnounced() throws Exception {
        List<EdgeStateEntry> edges = List.of(
                new EdgeStateEntry(UUID.randomUUID(), "arrived"), new EdgeStateEntry(UUID.randomUUID(), "not_yet"));

        internalRunService.updateEdgeStates(run.getId(), new InternalEdgeStatesRequest(edges));

        entityManager.flush();
        entityManager.clear();
        String stored = runRepo.findById(run.getId()).orElseThrow().getEdgeStates();
        assertThat(objectMapper.readTree(stored)).isEqualTo(objectMapper.valueToTree(edges));
        verify(runEventPublisher).publishEdgeStatesChanged(run.getId());
    }

    @Test
    void aReportLeavesTheRunsOtherColumnsAsAnotherWriterLeftThem() {
        // Written behind this persistence context, as a concurrent status write or cancel would be.
        Instant completedAt = Instant.parse("2026-12-13T10:00:00Z");
        entityManager
                .createNativeQuery("UPDATE workflow_run SET status = 'completed', completed_at = :at,"
                        + " story_spec_version = 3 WHERE id = :id")
                .setParameter("at", completedAt)
                .setParameter("id", run.getId())
                .executeUpdate();

        internalRunService.updateEdgeStates(
                run.getId(), new InternalEdgeStatesRequest(List.of(new EdgeStateEntry(UUID.randomUUID(), "arrived"))));

        entityManager.flush();
        entityManager.clear();
        WorkflowRun stored = runRepo.findById(run.getId()).orElseThrow();
        assertThat(stored.getStatus()).isEqualTo(WorkflowRunStatus.completed);
        assertThat(stored.getCompletedAt()).isEqualTo(completedAt);
        assertThat(stored.getStorySpecVersion()).isEqualTo(3);
        assertThat(stored.getEdgeStates()).isNotNull();
    }

    @Test
    void aReportForAnUnknownOrDeletedRunIsNotFound() {
        var req = new InternalEdgeStatesRequest(List.of(new EdgeStateEntry(UUID.randomUUID(), "arrived")));
        entityManager
                .createNativeQuery("UPDATE workflow_run SET deleted_at = now() WHERE id = :id")
                .setParameter("id", run.getId())
                .executeUpdate();
        entityManager.clear();

        assertThatThrownBy(() -> internalRunService.updateEdgeStates(UUID.randomUUID(), req))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> internalRunService.updateEdgeStates(run.getId(), req))
                .isInstanceOf(NotFoundException.class);
        verifyNoInteractions(runEventPublisher);
    }

    @Test
    void anUnknownStateIsRefused() {
        var req = new InternalEdgeStatesRequest(List.of(new EdgeStateEntry(UUID.randomUUID(), "maybe")));

        assertThatThrownBy(() -> internalRunService.updateEdgeStates(run.getId(), req))
                .isInstanceOf(BadRequestException.class);

        entityManager.flush();
        entityManager.clear();
        assertThat(runRepo.findById(run.getId()).orElseThrow().getEdgeStates()).isNull();
        verifyNoInteractions(runEventPublisher);
    }

    @Test
    void aMissingStateIsRefused() {
        var req = new InternalEdgeStatesRequest(List.of(new EdgeStateEntry(UUID.randomUUID(), null)));

        assertThatThrownBy(() -> internalRunService.updateEdgeStates(run.getId(), req))
                .isInstanceOf(BadRequestException.class);
        verifyNoInteractions(runEventPublisher);
    }

    @Test
    void aRunWithoutReportsHasNoEdgeStates() {
        assertThat(runService.getRun(run.getId()).edgeStates()).isEmpty();
    }
}
