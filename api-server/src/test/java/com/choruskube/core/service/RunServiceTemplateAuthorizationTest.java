package com.choruskube.core.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.choruskube.core.dto.CreateRunRequest;
import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class RunServiceTemplateAuthorizationTest {

    @Mock
    private WorkflowRunRepository runRepo;

    @Mock
    private NodeExecutionRepository execRepo;

    @Mock
    private TemplateEdgeRepository edgeRepo;

    @Mock
    private GraphSnapshotBuilder snapshotBuilder;

    @Mock
    private GraphTemplateRepository graphTemplateRepo;

    @Mock
    private TemplateNodeRepository templateNodeRepo;

    @Mock
    private GraphValidationService validationService;

    @Mock
    private ExecutionLogRepository executionLogRepo;

    @Mock
    private RunEventPublisher eventPublisher;

    @Mock
    private GitRepoRepository gitRepoRepo;

    @Mock
    private AuthorizationService authService;

    @Mock
    private AuditSink auditService;

    private RunService service;
    private final ObjectMapper objectMapper = new ObjectMapper();

    @BeforeEach
    void setUp() {
        service = new RunService(
                runRepo,
                execRepo,
                edgeRepo,
                snapshotBuilder,
                graphTemplateRepo,
                templateNodeRepo,
                validationService,
                executionLogRepo,
                objectMapper,
                eventPublisher,
                gitRepoRepo,
                authService,
                Optional.empty(), // quotaService
                null, // placements
                null, // workflowClients
                null, // usageSink
                auditService, // auditSink
                null, // storagePrefixResolver
                org.mockito.Mockito.mock(RunStorageScope.class),
                null, // runPullRequestService
                null, // softwareProjectRepo
                null, // repoGroupMemberRepo
                null, // credentialPreflightChecker
                mock(UploadService.class), // uploadService
                null, // taskRepo
                null, // storyRepo
                null, // epicRepo
                null, // artifactResolutionService
                null, // applicationEventPublisher
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                null, // roadmapCandidateMaterializer
                null, // roadmapCandidatesArtifactResolver
                null, // nodeExecutionClaimService
                null, // escalationContextResolver
                null, // roadmapProposalValidator - unused (approve-time validation not exercised)
                null, // taskSettlement
                org.mockito.Mockito.mock(GateRecheckService.class),
                org.mockito.Mockito.mock(GateFinalizeService.class),
                null, // storySpecService
                null, // runtimeCatalog
                null, // runtimeCapabilityPreflight
                null // storyRunTasks
                );
    }

    @Test
    void startRun_checksTemplateReadAccessBeforeStarting() {
        UUID templateId = UUID.randomUUID();
        GraphTemplate template = new GraphTemplate();
        template.setId(templateId);
        template.setSystem(true);
        when(graphTemplateRepo.findById(templateId)).thenReturn(Optional.of(template));
        when(templateNodeRepo.findByGraphTemplateId(templateId)).thenReturn(List.of());
        when(edgeRepo.findByGraphTemplateId(templateId)).thenReturn(List.of());
        when(validationService.validate(any(), any()))
                .thenReturn(new ValidationResponse(false, List.of("empty template")));

        // Validation fails, so the run is never created — but authorization must already
        // have happened by then.
        assertThrows(
                ValidationException.class,
                () -> service.startRun(new CreateRunRequest(templateId, Map.of(), "n", null)));

        verify(authService).checkTemplateReadAccess(true, templateId);
    }

    @Test
    void startRunRefusesATemplateVersionWithUndeclaredEdges() {
        UUID templateId = UUID.randomUUID();
        GraphTemplate template = new GraphTemplate();
        template.setId(templateId);
        template.setSystem(true);
        when(graphTemplateRepo.findById(templateId)).thenReturn(Optional.of(template));
        var a = new com.choruskube.core.model.TemplateNode();
        a.setId(UUID.randomUUID());
        a.setLabel("a");
        a.setEntrypoint(true);
        var b = new com.choruskube.core.model.TemplateNode();
        b.setId(UUID.randomUUID());
        b.setLabel("b");
        var undeclared = new com.choruskube.core.model.TemplateEdge();
        undeclared.setSourceNodeId(a.getId());
        undeclared.setTargetNodeId(b.getId());
        when(templateNodeRepo.findByGraphTemplateId(templateId)).thenReturn(List.of(a, b));
        when(edgeRepo.findByGraphTemplateId(templateId)).thenReturn(List.of(undeclared));
        var realValidation = new GraphValidationService(objectMapper, mock(NodeDefinitionRepository.class));
        when(validationService.validate(any(), any()))
                .thenAnswer(
                        invocation -> realValidation.validate(invocation.getArgument(0), invocation.getArgument(1)));

        var thrown = assertThrows(
                ValidationException.class,
                () -> service.startRun(new CreateRunRequest(templateId, Map.of(), "n", null)));

        assertTrue(thrown.getErrors().contains(GraphValidationService.UNDECLARED_KIND));
    }
}
