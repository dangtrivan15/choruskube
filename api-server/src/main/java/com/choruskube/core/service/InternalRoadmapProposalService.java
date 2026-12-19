package com.choruskube.core.service;

import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.dto.RoadmapProposalValidationResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StoryRunTaskRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * Guards the agent-facing roadmap routes: every one of them requires the calling node execution to
 * belong to the run named in the path, and the six direct write routes are refused outright when
 * that run's workflow reviews roadmap changes at a gate — {@code propose-roadmap} is the only path
 * left for such a run, save that a Story run's Build and Review may add a Task to the run's own
 * Story. Also answers {@code propose-roadmap}'s own validate call, at agent strictness.
 */
@Service
public class InternalRoadmapProposalService {

    /** Plan is deliberately absent: the Tasks it proposes reach the roadmap only through Approve Plan's review. */
    private static final Set<String> TASK_ADDING_LABELS = Set.of(StoryRunGraph.BUILD, StoryRunGraph.REVIEW);

    private final NodeExecutionRepository execRepo;
    private final WorkflowRunRepository runRepo;
    private final TemplateNodeRepository templateNodeRepo;
    private final StoryRunTaskRepository storyRunTaskRepo;
    private final RoadmapGateResolver gateResolver;
    private final RoadmapProposalValidator validator;
    private final ObjectMapper objectMapper;

    public InternalRoadmapProposalService(
            NodeExecutionRepository execRepo,
            WorkflowRunRepository runRepo,
            TemplateNodeRepository templateNodeRepo,
            StoryRunTaskRepository storyRunTaskRepo,
            RoadmapGateResolver gateResolver,
            RoadmapProposalValidator validator,
            ObjectMapper objectMapper) {
        this.execRepo = execRepo;
        this.runRepo = runRepo;
        this.templateNodeRepo = templateNodeRepo;
        this.storyRunTaskRepo = storyRunTaskRepo;
        this.gateResolver = gateResolver;
        this.validator = validator;
        this.objectMapper = objectMapper;
    }

    /**
     * Every agent-facing roadmap route (reads included) requires the calling node execution to
     * belong to the run named in the path — the node executions carry no authorization of their
     * own, inheriting it entirely from their parent run (see {@link NodeExecutionUtil}).
     */
    public void requireCallerInRun(UUID runId, UUID nodeExecId) {
        callerInRun(runId, nodeExecId);
    }

    private NodeExecution callerInRun(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        NodeExecutionUtil.requireInRun(exec, runId);
        return exec;
    }

    /**
     * Refuses a direct roadmap write when the run's workflow reviews roadmap changes at a gate —
     * such a run may only describe deferred work in a proposal and install it with {@code
     * propose-roadmap}, so the reviewer creates the items on approval instead of an agent creating
     * them unreviewed.
     */
    public void assertAgentRoadmapWriteAllowed(UUID runId, UUID nodeExecId) {
        requireCallerInRun(runId, nodeExecId);
        Optional<RoadmapGateResolver.RoadmapGate> anyGate = gateResolver.forRun(runId);
        if (anyGate.isPresent()) {
            // A run can have several gates; the one named must be the one this caller's proposal reaches.
            RoadmapGateResolver.RoadmapGate gate =
                    gateResolver.forExecution(runId, nodeExecId).orElse(anyGate.get());
            throw new ForbiddenException("This workflow reviews roadmap changes at its '"
                    + gate.label()
                    + "' gate, so agents cannot create or edit roadmap items directly. Describe them in a"
                    + " proposal and install it with `propose-roadmap --file <path>`; the reviewer creates them"
                    + " on approval.");
        }
    }

    /**
     * Lets a Story run's Build or Review create a Task in the run's own Story, where the Task joins
     * the run's set; every other caller is held to {@link #assertAgentRoadmapWriteAllowed}. An empty
     * set is refused: no approval applied a plan to it, so filling it would deliver Tasks no person
     * approved.
     *
     * @return whether the new Task joins the calling run's set
     */
    public boolean assertAgentTaskCreateAllowed(UUID runId, UUID nodeExecId, UUID storyId) {
        NodeExecution exec = callerInRun(runId, nodeExecId);
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        if (storyId.equals(run.getStoryId()) && run.getTaskId() == null && addsTasks(exec)) {
            if (!storyRunTaskRepo.existsByRunId(runId)) {
                throw new ConflictException("This run's Task set is empty: no approved plan was applied to it, so"
                        + " a Task created now would join a set no one approved. Report `replan` so the Story is"
                        + " planned and approved again.");
            }
            return true;
        }
        assertAgentRoadmapWriteAllowed(runId, nodeExecId);
        return false;
    }

    private boolean addsTasks(NodeExecution exec) {
        return templateNodeRepo
                .findById(exec.getTemplateNodeId())
                .map(TemplateNode::getLabel)
                .filter(TASK_ADDING_LABELS::contains)
                .isPresent();
    }

    public RoadmapProposalValidationResponse validate(UUID runId, UUID nodeExecId, JsonNode body) {
        requireCallerInRun(runId, nodeExecId);
        RoadmapGateResolver.RoadmapGate gate = gateResolver
                .forExecution(runId, nodeExecId)
                .orElseThrow(() -> new ConflictException(
                        "This workflow has no roadmap review gate, so a proposal would never be reviewed. File a"
                                + " GitHub issue for deferred work instead."));
        RoadmapCandidatesDocument doc = RoadmapDocumentBinding.bind(objectMapper, body);

        List<String> violations =
                validator.validate(runId, doc, gate.mode(), RoadmapProposalValidator.Strictness.AGENT);
        if (!violations.isEmpty()) {
            throw new ValidationException(violations);
        }

        RoadmapProposalValidator.Summary summary = validator.summarize(doc);
        return new RoadmapProposalValidationResponse(
                gate.mode().name(),
                gate.label(),
                summary.newEpics(),
                summary.newStories(),
                summary.newTasks(),
                summary.existingItems(),
                summary.dependencies());
    }
}
