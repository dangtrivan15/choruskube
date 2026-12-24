package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.choruskube.core.config.SingleTenant;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.credential.CredentialPreflightChecker;
import com.choruskube.core.dto.CreateRunRequest;
import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.exception.MissingRuntimeCapabilityException;
import com.choruskube.core.exception.UnknownAgentRuntimeException;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.RepoGroup;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.UsageSink;
import com.choruskube.core.repository.*;
import com.choruskube.core.runtime.AgentRuntimeCatalog;
import com.choruskube.core.runtime.AgentRuntimeProperties;
import com.choruskube.core.runtime.RuntimeCapability;
import com.choruskube.core.runtime.RuntimeCapabilityPreflight;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.api.common.v1.WorkflowExecution;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowStub;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** The runtime a run starts with is chosen once, at start, and written into the run's inputs. */
@ExtendWith(MockitoExtension.class)
class RunServiceRuntimeTest {

    @Mock
    private WorkflowRunRepository runRepo;

    @Mock
    private GraphSnapshotBuilder snapshotBuilder;

    @Mock
    private WorkflowClient workflowClient;

    @Mock
    private GraphTemplateRepository graphTemplateRepo;

    @Mock
    private TemplateNodeRepository templateNodeRepo;

    @Mock
    private TemplateEdgeRepository edgeRepo;

    @Mock
    private GraphValidationService validationService;

    @Mock
    private QuotaChecker quotaService;

    @Mock
    private RunPlacementService placements;

    @Mock
    private WorkflowClientRegistry workflowClients;

    @Mock
    private StoragePrefixResolver storagePrefixResolver;

    @Mock
    private CredentialPreflightChecker credentialPreflightChecker;

    @Mock
    private WorkflowStub workflowStub;

    private RunService service;
    private final ObjectMapper objectMapper = new ObjectMapper();

    private static final UUID TEMPLATE_ID = UUID.randomUUID();
    private static final UUID SAVED_RUN_ID = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        TransactionSynchronizationManager.initSynchronization();
        lenient().when(storagePrefixResolver.storagePrefixForRun(any())).thenReturn(SingleTenant.SLUG);
        AgentRuntimeCatalog catalog = new AgentRuntimeCatalog(new AgentRuntimeProperties(
                "claude-code",
                Map.of(
                        "claude-code",
                        new AgentRuntimeProperties.Entry("anthropic", List.of("repo_sessions")),
                        "rt2",
                        new AgentRuntimeProperties.Entry("v2", List.of()))));
        service = new RunService(
                runRepo,
                mock(NodeExecutionRepository.class),
                edgeRepo,
                snapshotBuilder,
                graphTemplateRepo,
                templateNodeRepo,
                validationService,
                mock(ExecutionLogRepository.class),
                objectMapper,
                mock(RunEventPublisher.class),
                mock(GitRepoRepository.class),
                new AuthorizationService(new AlwaysAllowAuthorizationStrategy(), false),
                Optional.of(quotaService),
                placements,
                workflowClients,
                mock(UsageSink.class),
                null,
                storagePrefixResolver,
                mock(RunStorageScope.class),
                mock(RunPullRequestService.class),
                mock(SoftwareProjectRepository.class),
                mock(RepoGroupMemberRepository.class),
                credentialPreflightChecker,
                mock(UploadService.class),
                null,
                null,
                null,
                null,
                mock(ApplicationEventPublisher.class),
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                null,
                null,
                null,
                null,
                null,
                null,
                mock(GateRecheckService.class),
                mock(GateFinalizeService.class),
                catalog,
                new RuntimeCapabilityPreflight(snapshotBuilder),
                null, // storyRunTasks
                null,
                null);
    }

    @AfterEach
    void tearDown() {
        TransactionSynchronizationManager.clearSynchronization();
    }

    private void stubStart() {
        GraphTemplate template = new GraphTemplate();
        template.setId(TEMPLATE_ID);
        template.setName("Test Template");
        template.setInputSchema("[]");
        when(graphTemplateRepo.findById(TEMPLATE_ID)).thenReturn(Optional.of(template));
        when(templateNodeRepo.findByGraphTemplateId(TEMPLATE_ID)).thenReturn(List.of());
        when(edgeRepo.findByGraphTemplateId(TEMPLATE_ID)).thenReturn(List.of());
        when(validationService.validate(any(), any())).thenReturn(new ValidationResponse(true, List.of()));
        WorkflowRun savedRun = new WorkflowRun();
        savedRun.setId(SAVED_RUN_ID);
        savedRun.setGraphTemplateId(TEMPLATE_ID);
        savedRun.setStatus(WorkflowRunStatus.pending);
        lenient().when(runRepo.save(any())).thenReturn(savedRun);
        lenient().when(placements.placeFor(any())).thenReturn(new RunPlacement("choruskube", "choruskube"));
        lenient().when(workflowClients.clientFor(any())).thenReturn(workflowClient);
        lenient()
                .when(workflowClient.newUntypedWorkflowStub(anyString(), any()))
                .thenReturn(workflowStub);
        lenient().when(workflowStub.start(any())).thenReturn(WorkflowExecution.getDefaultInstance());
    }

    private RepoGroup projectWithRuntime(String runtime) {
        RepoGroup project = new RepoGroup();
        project.setName("proj");
        project.setRuntime(runtime);
        return project;
    }

    private JsonNode firstSavedInputs() throws Exception {
        ArgumentCaptor<WorkflowRun> saved = ArgumentCaptor.forClass(WorkflowRun.class);
        verify(runRepo, org.mockito.Mockito.atLeastOnce()).save(saved.capture());
        return objectMapper.readTree(saved.getAllValues().get(0).getInputs());
    }

    @Test
    void startRun_noProject_writesDefaultRuntimeAndVendor() throws Exception {
        stubStart();

        service.startRun(new CreateRunRequest(TEMPLATE_ID, Map.of(), "r", null));

        JsonNode inputs = firstSavedInputs();
        assertThat(inputs.get("runtime").asText()).isEqualTo("claude-code");
        assertThat(inputs.get("model_vendor").asText()).isEqualTo("anthropic");
    }

    @Test
    void startRun_projectRuntime_wins() throws Exception {
        stubStart();
        when(snapshotBuilder.projectFor(any(), any())).thenReturn(projectWithRuntime("rt2"));

        service.startRun(new CreateRunRequest(TEMPLATE_ID, Map.of(), "r", null));

        JsonNode inputs = firstSavedInputs();
        assertThat(inputs.get("runtime").asText()).isEqualTo("rt2");
        assertThat(inputs.get("model_vendor").asText()).isEqualTo("v2");
    }

    @Test
    void startRun_overwritesClientSuppliedRuntimeInputs() throws Exception {
        stubStart();

        service.startRun(
                new CreateRunRequest(TEMPLATE_ID, Map.of("runtime", "mock", "model_vendor", "none"), "r", null));

        JsonNode inputs = firstSavedInputs();
        assertThat(inputs.get("runtime").asText()).isEqualTo("claude-code");
        assertThat(inputs.get("model_vendor").asText()).isEqualTo("anthropic");
    }

    @Test
    void startRun_projectRuntimeMissingFromCatalog_400_nothingSaved() {
        stubStart();
        when(snapshotBuilder.projectFor(any(), any())).thenReturn(projectWithRuntime("gone"));

        assertThatThrownBy(() -> service.startRun(new CreateRunRequest(TEMPLATE_ID, Map.of(), "r", null)))
                .isInstanceOf(UnknownAgentRuntimeException.class)
                .hasMessage("Project 'proj' names agent runtime 'gone', which this installation does not offer");

        verify(runRepo, never()).save(any());
    }

    @Test
    void startRun_missingCapability_400() {
        stubStart();
        when(snapshotBuilder.projectFor(any(), any())).thenReturn(projectWithRuntime("rt2"));
        when(snapshotBuilder.agentNodeRequirements(TEMPLATE_ID))
                .thenReturn(List.of(new GraphSnapshotBuilder.NodeRuntimeRequirement(
                        "Implement", Set.of(RuntimeCapability.REPO_SESSIONS))));

        assertThatThrownBy(() -> service.startRun(new CreateRunRequest(TEMPLATE_ID, Map.of(), "r", null)))
                .isInstanceOf(MissingRuntimeCapabilityException.class)
                .hasMessage("Node \"Implement\" needs the agent runtime capability \"repo_sessions\", "
                        + "which runtime \"rt2\" does not have");

        verify(snapshotBuilder).agentNodeRequirements(TEMPLATE_ID);
        verify(runRepo, never()).save(any());
        verify(credentialPreflightChecker, never()).checkPreflight(any());
    }

    @Test
    void startRun_capabilitiesPresent_checksCapabilityThenSavesThenCredentialPreflight() {
        stubStart();
        when(snapshotBuilder.agentNodeRequirements(TEMPLATE_ID))
                .thenReturn(List.of(new GraphSnapshotBuilder.NodeRuntimeRequirement(
                        "Implement", Set.of(RuntimeCapability.REPO_SESSIONS))));

        service.startRun(new CreateRunRequest(TEMPLATE_ID, Map.of(), "r", null));

        InOrder order = inOrder(snapshotBuilder, runRepo, credentialPreflightChecker);
        order.verify(snapshotBuilder).agentNodeRequirements(TEMPLATE_ID);
        order.verify(runRepo).save(any());
        order.verify(credentialPreflightChecker).checkPreflight(SAVED_RUN_ID);
    }
}
