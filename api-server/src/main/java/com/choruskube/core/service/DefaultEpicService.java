package com.choruskube.core.service;

import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.EpicUpdateRequest;
import com.choruskube.core.dto.InternalUpdateEpicRequest;
import com.choruskube.core.dto.MilestoneRef;
import com.choruskube.core.dto.RepoRef;
import com.choruskube.core.dto.SoftwareProjectRef;
import com.choruskube.core.event.MappableCreated;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.Milestone;
import com.choruskube.core.model.RepoGroup;
import com.choruskube.core.model.SoftwareProject;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.enums.BlockableItemType;
import com.choruskube.core.model.enums.BoardLane;
import com.choruskube.core.model.enums.Priority;
import com.choruskube.core.model.enums.Readiness;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.observability.AuditDetail;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.MilestoneRepository;
import com.choruskube.core.repository.SoftwareProjectRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.scope.ScopeProvider;
import com.choruskube.core.specification.BoardLaneSpecifications;
import com.choruskube.core.specification.LikePatterns;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DefaultEpicService implements EpicService {

    private static final Set<WorkItemStatus> VALID_BOARD_STAGES =
            EnumSet.of(WorkItemStatus.backlog, WorkItemStatus.in_progress, WorkItemStatus.rolled_out);

    private final EpicRepository repo;
    private final StoryRepository storyRepo;
    private final TaskRepository taskRepo;
    private final SoftwareProjectRepository softwareProjectRepo;
    private final MilestoneRepository milestoneRepo;
    private final AuthorizationService authService;
    private final RunEventPublisher eventPublisher;
    private final AuditSink auditSink;
    private final ObjectMapper objectMapper;
    private final ApplicationEventPublisher applicationEventPublisher;
    private final ScopeProvider scopeProvider;
    private final WorkItemDependencyService workItemDependencyService;
    private final EpicReadinessAssembler readinessAssembler;
    private final SoftwareProjectRefResolver softwareProjectRefResolver;
    private final StoryRunService storyRunService;
    private final StoryRunTaskService storyRunTasks;

    public DefaultEpicService(
            EpicRepository repo,
            StoryRepository storyRepo,
            TaskRepository taskRepo,
            SoftwareProjectRepository softwareProjectRepo,
            MilestoneRepository milestoneRepo,
            AuthorizationService authService,
            RunEventPublisher eventPublisher,
            AuditSink auditSink,
            ObjectMapper objectMapper,
            ApplicationEventPublisher applicationEventPublisher,
            ScopeProvider scopeProvider,
            WorkItemDependencyService workItemDependencyService,
            EpicReadinessAssembler readinessAssembler,
            SoftwareProjectRefResolver softwareProjectRefResolver,
            StoryRunService storyRunService,
            StoryRunTaskService storyRunTasks) {
        this.repo = repo;
        this.storyRepo = storyRepo;
        this.taskRepo = taskRepo;
        this.softwareProjectRepo = softwareProjectRepo;
        this.milestoneRepo = milestoneRepo;
        this.authService = authService;
        this.eventPublisher = eventPublisher;
        this.auditSink = auditSink;
        this.objectMapper = objectMapper;
        this.applicationEventPublisher = applicationEventPublisher;
        this.scopeProvider = scopeProvider;
        this.workItemDependencyService = workItemDependencyService;
        this.readinessAssembler = readinessAssembler;
        this.softwareProjectRefResolver = softwareProjectRefResolver;
        this.storyRunService = storyRunService;
        this.storyRunTasks = storyRunTasks;
    }

    @Override
    @Transactional
    public EpicResponse create(EpicRequest request) {
        SoftwareProject project = loadSoftwareProject(request.softwareProjectId());
        // Caller-vs-resource guard: the target project must belong to the caller's org (TenantContext
        // present on this request path). No-op under always-allow; throws ForbiddenException (403) on
        // mismatch under auth.
        authService.checkOrgAccess("software_project", project.getId());
        Epic epic = persistEpic(request, project);
        applicationEventPublisher.publishEvent(MappableCreated.of("epic", epic.getId()));
        eventPublisher.publishRoadmapItemChanged("epic", epic.getId(), "backlog");
        auditSink.record(AuditSink.EPIC_CREATED, "epic", epic.getId(), detailJson(null, snapshot(epic)));
        return toResponse(epic, project);
    }

    @Override
    @Transactional
    public EpicResponse create(EpicRequest request, UUID runId) {
        // Agent/internal entry: no request-scoped TenantContext, so this path is unaudited.
        SoftwareProject project = loadSoftwareProject(request.softwareProjectId());
        authService.assertSameOrg("software_project", project.getId(), "workflow_run", runId);
        Epic epic = persistEpic(request, project);
        applicationEventPublisher.publishEvent(
                MappableCreated.withParent("epic", epic.getId(), "software_project", project.getId()));
        eventPublisher.publishRoadmapItemChanged("epic", epic.getId(), "backlog");
        return toResponse(epic, project);
    }

    private Epic persistEpic(EpicRequest request, SoftwareProject project) {
        Epic epic = new Epic();
        epic.setTitle(request.title());
        epic.setDescription(request.description());
        epic.setMotivation(request.motivation());
        epic.setSoftwareProjectId(project.getId());
        // Create-time priority: absent (null) defaults to medium, mirroring the DB column default.
        epic.setPriority(request.priority() != null ? request.priority() : Priority.medium);
        return repo.save(epic);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<EpicResponse> list(
            String title, Readiness readiness, Priority priority, UUID milestoneId, BoardLane lane, Pageable pageable) {
        Specification<Epic> spec = scopeProvider.scope(Epic.class);
        if (title != null && !title.isBlank()) {
            String pattern = LikePatterns.containsIgnoreCase(title);
            spec = spec.and((root, query, cb) -> cb.like(cb.lower(root.get("title")), pattern));
        }
        if (priority != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("priority"), priority));
        }
        if (milestoneId != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("milestoneId"), milestoneId));
        }
        if (lane != null) {
            spec = spec.and(BoardLaneSpecifications.inLane(lane, BoardLaneSpecifications.epicTasks()));
        }
        if (readiness == null) {
            // Pre-feature path, unchanged: SQL-level pagination. readyItemCount is still populated
            // on every returned EpicResponse, but pagination itself stays DB-side.
            Page<Epic> page = repo.findAll(spec, pageable);
            List<EpicResponse> content = toResponses(page.getContent(), ReadinessAuthMode.PUBLIC, null);
            return new PageImpl<>(content, pageable, page.getTotalElements());
        }
        // Readiness filter active: readyItemCount is not a stored column, so filtering requires
        // loading every Epic matching the non-readiness filters, computing readiness for all of
        // them, filtering, then paginating the result in memory.
        List<Epic> matching = repo.findAll(spec, pageable.getSort());
        List<EpicResponse> responses = toResponses(matching, ReadinessAuthMode.PUBLIC, null);
        List<EpicResponse> filtered = readiness == Readiness.READY
                ? responses.stream().filter(r -> r.readyItemCount() > 0).toList()
                // Only READY is a meaningful filter value today — any other non-null
                // Readiness (i.e. BLOCKED) yields no candidates rather than silently falling back
                // to the unfiltered page.
                : List.of();
        int total = filtered.size();
        int fromIndex = Math.min((int) pageable.getOffset(), total);
        int toIndex = Math.min(fromIndex + pageable.getPageSize(), total);
        return new PageImpl<>(filtered.subList(fromIndex, toIndex), pageable, total);
    }

    @Override
    @Transactional(readOnly = true)
    public EpicResponse get(UUID id) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        return toResponse(epic);
    }

    @Override
    @Transactional
    public EpicResponse update(UUID id, EpicUpdateRequest request) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        if (hasStartedDescendantTasks(id)) {
            throw new ConflictException("Can only update an Epic while all of its Tasks are still in backlog");
        }
        Map<String, Object> beforeSnapshot = snapshot(epic);

        SoftwareProject newProject = loadSoftwareProject(request.softwareProjectId());
        // Caller-vs-resource guard: the new target project must belong to the caller's org. The
        // Epic itself was already checked via checkOrgAccess("epic", id) above, so the caller's
        // org == the Epic's org. No-op under always-allow; 403 on mismatch under auth.
        authService.checkOrgAccess("software_project", newProject.getId());
        UUID previousProjectId = epic.getSoftwareProjectId();
        epic.setTitle(request.title());
        epic.setDescription(request.description());
        epic.setMotivation(request.motivation());
        epic.setSoftwareProjectId(newProject.getId());
        // A Milestone is scoped to exactly one software_project (the "Group Epics
        // under a named Milestone / Release" feature), so re-pointing the Epic to a different
        // project would leave it tagged with a Milestone that no longer shares its project — the
        // same invariant assignMilestone rejects, but here on the project-change path update()
        // owns. Un-tag it (the SET NULL un-grouping semantics a Milestone delete already uses)
        // rather than let the invariant break; re-tagging under the new project stays a separate
        // PATCH /{id}/milestone.
        if (epic.getMilestoneId() != null && !newProject.getId().equals(previousProjectId)) {
            epic.setMilestoneId(null);
        }
        epic = repo.save(epic);

        EpicResponse response = toResponse(epic, newProject);
        auditSink.record(AuditSink.EPIC_UPDATED, "epic", id, detailJson(beforeSnapshot, snapshot(epic)));
        eventPublisher.publishRoadmapItemChanged(
                "epic", epic.getId(), epic.getStage().name());
        return response;
    }

    @Override
    @Transactional
    public void delete(UUID id) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        // A run start locks its Story before it records the run's Story, so the check below cannot
        // miss a run that commits meanwhile; deleting the Epic would null that run's Story.
        List<UUID> lockedStoryIds = storyRepo.findByEpicIdOrderByCreatedAtDesc(id).stream()
                .map(Story::getId)
                .sorted()
                .toList();
        lockedStoryIds.forEach(storyRepo::findWithLockById);
        if (!storyRunService.storiesWithLiveRun(lockedStoryIds).isEmpty()) {
            throw new ConflictException(
                    "Cannot delete an Epic while a live story run holds one of its Stories; cancel the run first");
        }
        if (hasStartedDescendantTasks(id)) {
            throw new ConflictException("Can only delete an Epic while all of its Tasks are still in backlog");
        }
        auditSink.record(AuditSink.EPIC_DELETED, "epic", id, detailJson(snapshot(epic), null));
        // Story/Task rows cascade-delete at the DB level (ON DELETE CASCADE on their FK to
        // Epic/Story respectively) when repo.delete(epic) below runs, but work_item_dependency has
        // no DB-level FK/ON DELETE CASCADE on its polymorphic blocking/blocked item columns, so any
        // edge referencing the Epic itself or a descendant Story/Task must be cleaned up here first —
        // otherwise it dangles, referencing a now-deleted item id, and breaks the Roadmap Graph
        // endpoint for whichever other, unrelated Epic is on the other end of that edge. Mirrors the
        // same cleanup DefaultStoryService#delete and DefaultTaskService#delete already do for their
        // own deletes.
        workItemDependencyService.deleteAllReferencing(BlockableItemType.epic, id);
        List<Story> stories = storyRepo.findByEpicIdOrderByCreatedAtDesc(id);
        for (Story story : stories) {
            workItemDependencyService.deleteAllReferencing(BlockableItemType.story, story.getId());
        }
        if (!stories.isEmpty()) {
            Set<UUID> storyIds = stories.stream().map(Story::getId).collect(Collectors.toSet());
            List<Task> tasks = taskRepo.findByStoryIdIn(storyIds);
            for (Task task : tasks) {
                workItemDependencyService.deleteAllReferencing(BlockableItemType.task, task.getId());
            }
            storyRunTasks.announceRemovalOf(tasks.stream().map(Task::getId).toList());
        }
        repo.delete(epic);
        eventPublisher.publishRoadmapItemChanged("epic", id, "deleted");
    }

    @Override
    @Transactional(readOnly = true)
    public List<EpicResponse> listInternal(UUID softwareProjectId, UUID runId) {
        List<Epic> epics = repo.findBySoftwareProjectIdOrderByCreatedAtDesc(softwareProjectId);
        if (epics.isEmpty()) return List.of();
        return toResponses(epics, ReadinessAuthMode.INTERNAL_RUN, runId);
    }

    @Override
    @Transactional
    public EpicResponse updateInternal(
            UUID epicId, UUID runSoftwareProjectId, UUID runId, InternalUpdateEpicRequest req) {
        Epic epic = findOrThrow(epicId);
        authService.assertSameOrg("epic", epic.getId(), "workflow_run", runId);
        if (!epic.getSoftwareProjectId().equals(runSoftwareProjectId)) {
            throw new ForbiddenException("Epic " + epicId + " does not belong to the run's software project");
        }
        // The "no edit once started" guard covers only the core descriptive fields below —
        // milestoneId is handled after it and is deliberately exempt, mirroring
        // assignMilestone's own exemption from this guard (the "Group Epics under a
        // named Milestone / Release" feature): a Milestone assignment must succeed even after
        // descendant Tasks have started.
        boolean touchesCoreFields = req.title() != null || req.description() != null || req.motivation() != null;
        if (touchesCoreFields && hasStartedDescendantTasks(epicId)) {
            throw new ConflictException("Can only update an Epic while all of its Tasks are still in backlog");
        }

        // PATCH semantics: null → skip; non-null → apply.
        if (req.title() != null) {
            if (req.title().isBlank()) {
                throw new BadRequestException("title must not be blank");
            }
            epic.setTitle(req.title());
        }
        if (req.description() != null) {
            if (req.description().isBlank()) {
                throw new BadRequestException("description must not be blank");
            }
            epic.setDescription(req.description());
        }
        if (req.motivation() != null) {
            // Empty/blank motivation clears the field; any non-blank value is stored as-is.
            epic.setMotivation(req.motivation().isBlank() ? null : req.motivation());
        }
        // milestoneId PATCH semantics differ from the fields above: null means "leave unchanged"
        // here (there is no way to distinguish "not supplied" from "explicitly clear" for a
        // nullable field on this internal PATCH-shaped request) — clearing a Milestone assignment
        // remains the standalone PATCH /{id}/milestone route's job (see InternalUpdateEpicRequest).
        if (req.milestoneId() != null) {
            Milestone milestone = milestoneRepo
                    .findById(req.milestoneId())
                    .orElseThrow(() -> new NotFoundException("Milestone not found: " + req.milestoneId()));
            if (!milestone.getSoftwareProjectId().equals(epic.getSoftwareProjectId())) {
                throw new BadRequestException(
                        "Milestone " + req.milestoneId() + " does not belong to the same project as Epic " + epicId);
            }
            epic.setMilestoneId(req.milestoneId());
        }

        epic = repo.save(epic);
        EpicResponse response = toResponse(epic);
        eventPublisher.publishRoadmapItemChanged(
                "epic", epic.getId(), epic.getStage().name());
        return response;
    }

    @Override
    @Transactional(readOnly = true)
    public EpicResponse getInternal(UUID epicId, UUID runId, UUID runSoftwareProjectId) {
        Epic epic = findOrThrow(epicId);
        authService.assertSameOrg("epic", epic.getId(), "workflow_run", runId);
        if (!epic.getSoftwareProjectId().equals(runSoftwareProjectId)) {
            throw new ForbiddenException("Epic " + epicId + " does not belong to the run's software project");
        }
        return toResponse(epic);
    }

    @Override
    @Transactional
    public EpicResponse updateStage(UUID id, WorkItemStatus stage) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        if (!VALID_BOARD_STAGES.contains(stage)) {
            throw new BadRequestException("Invalid board stage: " + stage);
        }
        // Deliberately no hasStartedDescendantTasks(id) guard here: unlike the full PUT edit path,
        // stage moves on the roadmap board must succeed even after descendant Tasks have started.
        Map<String, Object> beforeSnapshot = snapshot(epic);
        epic.setStage(stage);
        epic = repo.save(epic);

        EpicResponse response = toResponse(epic);
        auditSink.record(AuditSink.EPIC_STAGE_UPDATED, "epic", id, detailJson(beforeSnapshot, snapshot(epic)));
        eventPublisher.publishRoadmapItemChanged("epic", epic.getId(), stage.name());
        return response;
    }

    @Override
    @Transactional
    public EpicResponse updatePriority(UUID id, Priority priority) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        // Deliberately no hasStartedDescendantTasks(id) guard here: like updateStage, a priority
        // change must succeed even after descendant Tasks have started. Every Priority enum value
        // is valid (unlike board stages, which exclude `done`), so there is no value-subset check.
        Map<String, Object> beforeSnapshot = snapshot(epic);
        epic.setPriority(priority);
        epic = repo.save(epic);

        EpicResponse response = toResponse(epic);
        auditSink.record(AuditSink.EPIC_PRIORITY_UPDATED, "epic", id, detailJson(beforeSnapshot, snapshot(epic)));
        eventPublisher.publishRoadmapItemChanged(
                "epic", epic.getId(), epic.getStage().name());
        return response;
    }

    @Override
    @Transactional
    public EpicResponse updateTargetDate(UUID id, LocalDate targetDate) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        // Deliberately no hasStartedDescendantTasks(id) guard here: like updateStage/updatePriority,
        // a target date change must succeed even after descendant Tasks have started. No
        // value-subset check either — every LocalDate (including null, which clears it) is valid.
        Map<String, Object> beforeSnapshot = snapshot(epic);
        epic.setTargetDate(targetDate);
        epic = repo.save(epic);

        EpicResponse response = toResponse(epic);
        auditSink.record(AuditSink.EPIC_TARGET_DATE_UPDATED, "epic", id, detailJson(beforeSnapshot, snapshot(epic)));
        eventPublisher.publishRoadmapItemChanged(
                "epic", epic.getId(), epic.getStage().name());
        return response;
    }

    @Override
    @Transactional
    public EpicResponse assignMilestone(UUID id, UUID milestoneId) {
        Epic epic = findOrThrow(id);
        authService.checkOrgAccess("epic", id);
        // Deliberately no hasStartedDescendantTasks(id) guard here: like updateStage/
        // updatePriority/updateTargetDate, a Milestone assignment must succeed even after
        // descendant Tasks have started.
        Map<String, Object> beforeSnapshot = snapshot(epic);
        if (milestoneId != null) {
            Milestone milestone = milestoneRepo
                    .findById(milestoneId)
                    .orElseThrow(() -> new NotFoundException("Milestone not found: " + milestoneId));
            if (!milestone.getSoftwareProjectId().equals(epic.getSoftwareProjectId())) {
                throw new BadRequestException(
                        "Milestone " + milestoneId + " does not belong to the same project as Epic " + id);
            }
        }
        epic.setMilestoneId(milestoneId);
        epic = repo.save(epic);

        EpicResponse response = toResponse(epic);
        auditSink.record(AuditSink.EPIC_MILESTONE_UPDATED, "epic", id, detailJson(beforeSnapshot, snapshot(epic)));
        eventPublisher.publishRoadmapItemChanged(
                "epic", epic.getId(), epic.getStage().name());
        return response;
    }

    /**
     * True if any Task under any Story of this Epic has left {@code backlog}.
     */
    private boolean hasStartedDescendantTasks(UUID epicId) {
        List<Story> stories = storyRepo.findByEpicIdOrderByCreatedAtDesc(epicId);
        if (stories.isEmpty()) return false;
        Set<UUID> storyIds = stories.stream().map(Story::getId).collect(Collectors.toSet());
        List<Task> tasks = taskRepo.findByStoryIdIn(storyIds);
        return tasks.stream().anyMatch(t -> t.getStatus() != WorkItemStatus.backlog);
    }

    /**
     * Batch-projection of a list of {@link Epic} entities into response DTOs. Avoids the N+1 that
     * a per-epic {@code toResponse} would incur by loading all referenced software_project rows,
     * all referenced Milestone rows, and all descendant Story/Task rows (for the rollup) in a
     * fixed number of queries. This is the path that backs {@code GET /epics} (list/board/
     * timeline) — without batch-loading Milestones here too, the returned {@code milestone} field
     * would never be populated on the list endpoint (only on the single-Epic {@link #toResponse}
     * path).
     */
    private List<EpicResponse> toResponses(List<Epic> epics, ReadinessAuthMode mode, UUID contextId) {
        Set<UUID> projectIds = epics.stream()
                .map(Epic::getSoftwareProjectId)
                .filter(Objects::nonNull)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        // Tolerates a soft-deleted project (its row is kept so linked Epics stay readable) — one
        // such Epic must not 404 the whole list/board/timeline.
        Map<UUID, SoftwareProjectRefResolver.Resolved> projectsById = softwareProjectRefResolver.resolveAll(projectIds);

        Set<UUID> milestoneIds = epics.stream()
                .map(Epic::getMilestoneId)
                .filter(Objects::nonNull)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        Map<UUID, MilestoneRef> milestoneRefsById = milestoneIds.isEmpty()
                ? Map.of()
                : milestoneRepo.findAllById(milestoneIds).stream()
                        .collect(Collectors.toMap(Milestone::getId, m -> new MilestoneRef(m.getId(), m.getName())));

        Map<UUID, RollupCalculator.Rollup> rollupsByEpicId = computeRollups(epics);
        Map<UUID, Long> readyItemCountsByEpicId = computeReadyItemCounts(epics, mode, contextId);

        List<EpicResponse> out = new ArrayList<>(epics.size());
        for (Epic e : epics) {
            SoftwareProjectRefResolver.Resolved project = projectsById.get(e.getSoftwareProjectId());
            if (project == null) {
                throw new NotFoundException(
                        "SoftwareProject not found for epic " + e.getId() + ": " + e.getSoftwareProjectId());
            }
            RollupCalculator.Rollup rollup =
                    rollupsByEpicId.getOrDefault(e.getId(), new RollupCalculator.Rollup(0, 0, 0));
            long readyItemCount = readyItemCountsByEpicId.getOrDefault(e.getId(), 0L);
            MilestoneRef milestone = e.getMilestoneId() != null ? milestoneRefsById.get(e.getMilestoneId()) : null;
            out.add(buildResponse(e, project.ref(), project.repos(), rollup, readyItemCount, milestone));
        }
        return out;
    }

    /**
     * Per-Epic "ready to start" rollup: for each Epic, reuses the same
     * per-Epic {@link EpicReadinessAssembler#loadEpicCandidates}/{@link
     * EpicReadinessAssembler#assemble} pair the Story/Task list endpoints already use — not the
     * batched {@link #computeRollups} pattern — so this count stays exactly consistent with the
     * per-item {@code readiness} the Story/Task lists render. {@code mode} must match the caller:
     * {@link ReadinessAuthMode#PUBLIC} reads a request-scoped tenant context that an agent call
     * does not have, so {@link #listInternal} passes {@link ReadinessAuthMode#INTERNAL_RUN}.
     *
     * <p>What counts is decided by {@link EpicReadinessAssembler#isStartable}: backlog Tasks
     * that are READY. Stories and the Epic itself are
     * containers and never counted, so this figure and {@code progress.totalTasks} are two
     * statements about the same tier.
     */
    private Map<UUID, Long> computeReadyItemCounts(List<Epic> epics, ReadinessAuthMode mode, UUID contextId) {
        Map<UUID, Long> result = new HashMap<>();
        for (Epic e : epics) {
            result.put(e.getId(), computeReadyItemCount(e.getId(), mode, contextId));
        }
        return result;
    }

    private long computeReadyItemCount(UUID epicId, ReadinessAuthMode mode, UUID contextId) {
        EpicReadinessAssembler.EpicCandidates candidates = readinessAssembler.loadEpicCandidates(epicId);
        EpicReadinessAssembler.Assembly assembly = readinessAssembler.assemble(candidates, mode, contextId);
        // Walks the Tasks rather than the readiness map, because the map also holds an entry for
        // every Story and for the Epic itself — containers, which EpicReadinessAssembler#isStartable
        // excludes by construction.
        long count = 0;
        for (List<Task> tasks : candidates.tasksByStoryId().values()) {
            count += EpicReadinessAssembler.startableCount(tasks, assembly);
        }
        return count;
    }

    /** Batched (N+1-avoiding) rollup computation for a page/list of Epics — one query per level. */
    private Map<UUID, RollupCalculator.Rollup> computeRollups(List<Epic> epics) {
        Set<UUID> epicIds = epics.stream().map(Epic::getId).collect(Collectors.toCollection(LinkedHashSet::new));
        if (epicIds.isEmpty()) return Map.of();

        List<Story> stories = storyRepo.findByEpicIdIn(epicIds);
        Set<UUID> storyIds = stories.stream().map(Story::getId).collect(Collectors.toCollection(LinkedHashSet::new));
        List<Task> tasks = storyIds.isEmpty() ? List.of() : taskRepo.findByStoryIdIn(storyIds);

        Map<UUID, List<Task>> tasksByStoryId = tasks.stream().collect(Collectors.groupingBy(Task::getStoryId));
        Map<UUID, List<UUID>> storyIdsByEpicId = stories.stream()
                .collect(
                        Collectors.groupingBy(Story::getEpicId, Collectors.mapping(Story::getId, Collectors.toList())));

        Map<UUID, RollupCalculator.Rollup> result = new HashMap<>();
        for (UUID epicId : epicIds) {
            List<Task> epicTasks = new ArrayList<>();
            for (UUID storyId : storyIdsByEpicId.getOrDefault(epicId, List.of())) {
                epicTasks.addAll(tasksByStoryId.getOrDefault(storyId, List.of()));
            }
            result.put(epicId, RollupCalculator.compute(epicTasks));
        }
        return result;
    }

    private EpicResponse buildResponse(
            Epic e,
            SoftwareProjectRef projectRef,
            List<RepoRef> repos,
            RollupCalculator.Rollup rollup,
            long readyItemCount,
            MilestoneRef milestone) {
        return new EpicResponse(
                e.getId(),
                e.getTitle(),
                e.getDescription(),
                e.getMotivation(),
                e.getStage().name(),
                e.getPriority().name(),
                e.getTargetDate(),
                new EpicResponse.Progress(rollup.totalTasks(), rollup.doneTasks(), rollup.startedTasks()),
                projectRef,
                repos,
                e.getCreatedAt(),
                e.getUpdatedAt(),
                readyItemCount,
                milestone);
    }

    private SoftwareProjectRef toProjectRef(SoftwareProject project) {
        String type = (project instanceof RepoGroup) ? "repo_group" : "git_repo";
        return new SoftwareProjectRef(project.getId(), type, project.getName());
    }

    private List<RepoRef> reposOf(SoftwareProject project) {
        return project.resolveRepos().stream()
                .map(g -> new RepoRef(g.getId(), g.getUrl(), RepoNameUtil.deriveRepoName(g.getUrl())))
                .toList();
    }

    /**
     * Loads a non-deleted target software project by id (existence/soft-delete checks only). The
     * cross-org guard is intentionally NOT here: it differs per caller — request paths compare the
     * project against the caller's org ({@code checkOrgAccess}), while the agent create path compares
     * it against the run's org ({@code assertSameOrg}). Each caller runs the appropriate guard.
     */
    private SoftwareProject loadSoftwareProject(UUID softwareProjectId) {
        if (softwareProjectId == null) {
            throw new BadRequestException("softwareProjectId is required");
        }
        SoftwareProject project = softwareProjectRepo
                .findById(softwareProjectId)
                .orElseThrow(() -> new NotFoundException("SoftwareProject not found: " + softwareProjectId));
        if (project.getDeletedAt() != null) {
            throw new NotFoundException("SoftwareProject has been deleted: " + softwareProjectId);
        }
        return project;
    }

    private Map<String, Object> snapshot(Epic e) {
        Map<String, Object> snap = new LinkedHashMap<>();
        snap.put("title", e.getTitle());
        snap.put("description", e.getDescription());
        snap.put("motivation", e.getMotivation());
        snap.put(
                "software_project_id",
                e.getSoftwareProjectId() != null ? e.getSoftwareProjectId().toString() : null);
        snap.put("stage", e.getStage() != null ? e.getStage().name() : null);
        snap.put("priority", e.getPriority() != null ? e.getPriority().name() : null);
        snap.put("target_date", e.getTargetDate() != null ? e.getTargetDate().toString() : null);
        snap.put("milestone_id", e.getMilestoneId() != null ? e.getMilestoneId().toString() : null);
        return snap;
    }

    private String detailJson(Object before, Object after) {
        return AuditDetail.json(objectMapper, before, after);
    }

    private Epic findOrThrow(UUID id) {
        return repo.findById(id).orElseThrow(() -> new NotFoundException("Epic not found: " + id));
    }

    private EpicResponse toResponse(Epic e) {
        // Tolerates a soft-deleted project: its row is kept so a linked Epic still reads back rather
        // than 404-ing on get/updateStage/etc.
        SoftwareProjectRefResolver.Resolved project = softwareProjectRefResolver.resolve(e.getSoftwareProjectId());
        return toResponse(e, project.ref(), project.repos());
    }

    private EpicResponse toResponse(Epic e, SoftwareProject project) {
        return toResponse(e, toProjectRef(project), reposOf(project));
    }

    private EpicResponse toResponse(Epic e, SoftwareProjectRef projectRef, List<RepoRef> repos) {
        List<Story> stories = storyRepo.findByEpicIdOrderByCreatedAtDesc(e.getId());
        Set<UUID> storyIds = stories.stream().map(Story::getId).collect(Collectors.toSet());
        List<Task> tasks = storyIds.isEmpty() ? List.of() : taskRepo.findByStoryIdIn(storyIds);
        RollupCalculator.Rollup rollup = RollupCalculator.compute(tasks);
        // readyItemCount is deliberately NOT computed here (left 0): this single-Epic path is
        // shared by create/update/updateStage/get AND the internal (getInternal/updateInternal)
        // callers, which authorize cross-Epic external blockers differently (assertSameOrg, no
        // request-scoped TenantContext) than the public path (checkOrgAccess), and this path is
        // not told which caller it serves — computing it here would authorize with the wrong
        // mechanism on the internal path and double the external-blocker resolution work (and its authorization
        // calls) for callers like DefaultRoadmapGraphService that already do their own. Only the
        // list page populates it — no UI reachable through this single-Epic path
        // renders readyItemCount today.
        MilestoneRef milestone = e.getMilestoneId() != null
                ? milestoneRepo
                        .findById(e.getMilestoneId())
                        .map(m -> new MilestoneRef(m.getId(), m.getName()))
                        .orElse(null)
                : null;
        return buildResponse(e, projectRef, repos, rollup, 0, milestone);
    }
}
