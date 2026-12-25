package com.choruskube.core.service;

import com.choruskube.core.dto.EscalationContext;
import com.choruskube.core.dto.PendingGateCountResponse;
import com.choruskube.core.dto.PendingGateResponse;
import com.choruskube.core.dto.PredecessorOutput;
import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.StoryRunConfig;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.scope.ScopeProvider;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Path;
import java.time.Instant;
import java.util.*;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;

@Service
public class PendingGateService {

    private static final Logger logger = LoggerFactory.getLogger(PendingGateService.class);

    private final NodeExecutionRepository execRepo;
    private final WorkflowRunRepository runRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final ObjectMapper objectMapper;
    private final AuthorizationService authService;
    private final ArtifactResolutionService artifactResolutionService;
    private final ScopeProvider scopeProvider;
    private final DecisionOptionsResolver decisionOptionsResolver;
    private final RoadmapCandidatesArtifactResolver candidatesArtifactResolver;
    private final EscalationContextResolver escalationContextResolver;
    private final StoryRunTaskService storyRunTasks;
    private final StoryRepository storyRepo;
    private final EpicRepository epicRepo;

    public PendingGateService(
            NodeExecutionRepository execRepo,
            WorkflowRunRepository runRepo,
            GraphSnapshotBuilder snapshotBuilder,
            ObjectMapper objectMapper,
            AuthorizationService authService,
            ArtifactResolutionService artifactResolutionService,
            ScopeProvider scopeProvider,
            DecisionOptionsResolver decisionOptionsResolver,
            RoadmapCandidatesArtifactResolver candidatesArtifactResolver,
            EscalationContextResolver escalationContextResolver,
            StoryRunTaskService storyRunTasks,
            StoryRepository storyRepo,
            EpicRepository epicRepo) {
        this.execRepo = execRepo;
        this.runRepo = runRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.objectMapper = objectMapper;
        this.authService = authService;
        this.artifactResolutionService = artifactResolutionService;
        this.scopeProvider = scopeProvider;
        this.decisionOptionsResolver = decisionOptionsResolver;
        this.candidatesArtifactResolver = candidatesArtifactResolver;
        this.escalationContextResolver = escalationContextResolver;
        this.storyRunTasks = storyRunTasks;
        this.storyRepo = storyRepo;
        this.epicRepo = epicRepo;
    }

    private static final List<NodeExecutionStatus> GATE_STATUSES = List.of(NodeExecutionStatus.awaiting_human);

    public List<PendingGateResponse> getPendingGates() {
        Specification<NodeExecution> spec = gateStatusSpec().and(scopeProvider.scope(NodeExecution.class));
        List<NodeExecution> gateExecs = execRepo.findAll(spec);
        if (gateExecs.isEmpty()) {
            return List.of();
        }

        Set<UUID> runIds =
                gateExecs.stream().map(NodeExecution::getWorkflowRunId).collect(Collectors.toSet());
        Map<UUID, WorkflowRun> runsById =
                runRepo.findAllById(runIds).stream().collect(Collectors.toMap(WorkflowRun::getId, r -> r));

        Map<UUID, List<NodeExecution>> execsByRun = execRepo.findByWorkflowRunIdIn(runIds).stream()
                .collect(Collectors.groupingBy(NodeExecution::getWorkflowRunId));
        Map<UUID, RunStorySummary> storyByRunId = RunStorySummaries.byRunId(runsById.values(), storyRepo, epicRepo);

        return gateExecs.stream()
                .map(exec -> buildPendingGateResponse(exec, runsById, execsByRun, storyByRunId))
                .filter(Objects::nonNull)
                .toList();
    }

    /** Gates with no wait stamp, opened before it existed, go last in either direction, and the id breaks ties so paging is stable. */
    private static Specification<NodeExecution> orderByWaitingSince(Sort.Direction direction) {
        return (root, query, cb) -> {
            Path<Instant> waiting = root.get("waitingSince");
            Expression<Integer> unstamped =
                    cb.<Integer>selectCase().when(cb.isNull(waiting), 1).otherwise(0);
            query.orderBy(
                    cb.asc(unstamped),
                    direction.isAscending() ? cb.asc(waiting) : cb.desc(waiting),
                    cb.asc(root.get("id")));
            return cb.conjunction();
        };
    }

    public Page<PendingGateResponse> getPendingGates(Pageable pageable) {
        Specification<NodeExecution> spec = gateStatusSpec().and(scopeProvider.scope(NodeExecution.class));
        Pageable query = pageable;
        Sort.Order waitOrder = pageable.getSort().getOrderFor("waitingSince");
        if (pageable.isPaged()
                && waitOrder != null
                && pageable.getSort().stream().count() == 1) {
            // Criteria queries can't take a null precedence, so the order goes in the specification.
            spec = spec.and(orderByWaitingSince(waitOrder.getDirection()));
            query = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize());
        }
        Page<NodeExecution> gatePage = execRepo.findAll(spec, query);
        if (gatePage.isEmpty()) {
            return new PageImpl<>(List.of(), pageable, 0);
        }

        Set<UUID> runIds =
                gatePage.stream().map(NodeExecution::getWorkflowRunId).collect(Collectors.toSet());
        Map<UUID, WorkflowRun> runsById =
                runRepo.findAllById(runIds).stream().collect(Collectors.toMap(WorkflowRun::getId, r -> r));

        Map<UUID, List<NodeExecution>> execsByRun = execRepo.findByWorkflowRunIdIn(runIds).stream()
                .collect(Collectors.groupingBy(NodeExecution::getWorkflowRunId));
        Map<UUID, RunStorySummary> storyByRunId = RunStorySummaries.byRunId(runsById.values(), storyRepo, epicRepo);

        List<PendingGateResponse> responses = gatePage.stream()
                .map(exec -> buildPendingGateResponse(exec, runsById, execsByRun, storyByRunId))
                .filter(Objects::nonNull)
                .toList();

        return new PageImpl<>(responses, pageable, gatePage.getTotalElements());
    }

    public PendingGateCountResponse getPendingGateCount() {
        Specification<NodeExecution> spec = gateStatusSpec().and(scopeProvider.scope(NodeExecution.class));
        long count = execRepo.count(spec);
        return new PendingGateCountResponse((int) count);
    }

    private static Specification<NodeExecution> gateStatusSpec() {
        return (root, query, cb) -> root.get("status").in(GATE_STATUSES);
    }

    private PendingGateResponse buildPendingGateResponse(
            NodeExecution exec,
            Map<UUID, WorkflowRun> runsById,
            Map<UUID, List<NodeExecution>> execsByRun,
            Map<UUID, RunStorySummary> storyByRunId) {
        WorkflowRun run = runsById.get(exec.getWorkflowRunId());
        if (run == null) {
            logger.warn("Run not found for node execution {}", exec.getId());
            return null;
        }

        String runName = run.getName() != null ? run.getName() : "";

        String nodeLabel = "Unknown";
        Integer timeoutSeconds = null;
        List<PredecessorOutput> predecessorOutputs = List.of();
        List<String> decisionOptions = List.of();
        EscalationContext escalation = null;
        boolean seedsTaskSet = false;

        {
            try {
                JsonNode snapshot = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
                JsonNode nodesArr = snapshot.get("nodes");
                JsonNode edgesArr = snapshot.get("edges");

                Map<UUID, JsonNode> nodeMap = new HashMap<>();
                if (nodesArr != null) {
                    for (JsonNode n : nodesArr) {
                        UUID nodeId = UUID.fromString(n.get("template_node_id").asText());
                        nodeMap.put(nodeId, n);
                    }
                }

                JsonNode thisNode = nodeMap.get(exec.getTemplateNodeId());
                if (thisNode != null) {
                    nodeLabel = thisNode.has("label") ? thisNode.get("label").asText() : "Unknown";
                    if (thisNode.has("timeout_seconds")
                            && !thisNode.get("timeout_seconds").isNull()) {
                        timeoutSeconds = thisNode.get("timeout_seconds").asInt();
                    }
                }

                predecessorOutputs = findPredecessorOutputs(
                        exec.getTemplateNodeId(), edgesArr, nodeMap, execsByRun.getOrDefault(run.getId(), List.of()));

                // Decision options come from DecisionOptionsResolver — the same source
                // RunService's validator and the agent's list-decisions endpoint use, so the
                // three cannot drift.
                decisionOptions = decisionOptionsResolver.resolve(snapshot, exec.getTemplateNodeId());
                seedsTaskSet = StoryRunConfig.seedsTaskSet(
                        decisionOptionsResolver.findNodeConfigOverrides(nodesArr, exec.getTemplateNodeId()));

                // The walk above skips escalate edges, the only ones into the Supervisor, so its
                // predecessorOutputs is empty — this is the replacement context, built only when this
                // gate IS the hub.
                JsonNode hub = decisionOptionsResolver.findRoutingHub(snapshot);
                if (hub != null
                        && hub.get("template_node_id")
                                .asText()
                                .equals(exec.getTemplateNodeId().toString())) {
                    escalation = escalationContextResolver.resolve(run.getId());
                }
            } catch (Exception e) {
                logger.warn("Failed to parse graph snapshot for run {}: {}", run.getId(), e.getMessage());
            }
        }

        List<ResolvedArtifactGroup> requiredArtifacts =
                artifactResolutionService.resolveRequiredArtifacts(exec.getTemplateNodeId(), exec.getWorkflowRunId());

        RoadmapCandidatesDocument candidateBreakdown =
                candidatesArtifactResolver.resolve(run.getId(), requiredArtifacts);

        StoryRunTaskService.PlanReview planReview =
                seedsTaskSet && exec.getStatus() == NodeExecutionStatus.awaiting_human
                        ? storyRunTasks.reviewAt(run.getId(), requiredArtifacts)
                        : null;

        return new PendingGateResponse(
                exec.getId(),
                run.getId(),
                run.getStatus().name(),
                runName,
                nodeLabel,
                exec.getIteration(),
                timeoutSeconds,
                exec.getWaitingSince(),
                exec.getStatus().name(),
                predecessorOutputs,
                requiredArtifacts,
                decisionOptions,
                candidateBreakdown,
                escalation,
                planReview == null ? null : planReview.deletions(),
                planReview == null ? null : planReview.blockers(),
                storyByRunId.get(run.getId()));
    }

    private List<PredecessorOutput> findPredecessorOutputs(
            UUID targetNodeId, JsonNode edgesArr, Map<UUID, JsonNode> nodeMap, List<NodeExecution> allExecs) {
        if (edgesArr == null) {
            return List.of();
        }

        // Find direct predecessors (one level)
        Set<UUID> predecessorNodeIds = new LinkedHashSet<>();
        for (JsonNode edge : edgesArr) {
            if (DecisionOptionsResolver.isSupervisorEdge(edge)) {
                continue;
            }
            UUID tgtId = UUID.fromString(edge.get("target_node_id").asText());
            if (tgtId.equals(targetNodeId)) {
                UUID srcId = UUID.fromString(edge.get("source_node_id").asText());
                predecessorNodeIds.add(srcId);
            }
        }

        return predecessorNodeIds.stream()
                .map(predNodeId -> {
                    JsonNode predNode = nodeMap.get(predNodeId);
                    final String predLabel = (predNode != null && predNode.has("label"))
                            ? predNode.get("label").asText()
                            : "";

                    return allExecs.stream()
                            .filter(e -> e.getTemplateNodeId().equals(predNodeId)
                                    && e.getStatus() == NodeExecutionStatus.completed)
                            .max(Comparator.comparingInt(NodeExecution::getIteration))
                            .map(e -> new PredecessorOutput(
                                    e.getTemplateNodeId(), predLabel, e.getResult(), e.getArtifactRefs(), e.getId()))
                            .orElse(null);
                })
                .filter(Objects::nonNull)
                .toList();
    }
}
