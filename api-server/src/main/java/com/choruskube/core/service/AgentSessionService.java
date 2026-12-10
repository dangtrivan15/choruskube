package com.choruskube.core.service;

import com.choruskube.core.model.AgentSession;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.repository.AgentSessionRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Registry of warm agent pods. Each transition is one compare-and-set UPDATE, so concurrent
 * Workers, the pod's idle exit and a node's claim cannot both win the same row.
 */
@Service
public class AgentSessionService {

    /** A session whose pod has not been heard from within this window is not offered to a node. */
    static final Duration FRESHNESS = Duration.ofSeconds(60);

    private final AgentSessionRepository repo;
    private final WorkflowRunRepository runRepo;
    private final Clock clock;

    public AgentSessionService(AgentSessionRepository repo, WorkflowRunRepository runRepo, Clock clock) {
        this.repo = repo;
        this.runRepo = runRepo;
        this.clock = clock;
    }

    /** The first node arrives mounted, so the session starts busy and acknowledged. */
    @Transactional
    public UUID create(UUID runId, String launchSpec, String tokenHash, UUID firstExec, Instant deadline) {
        UUID id = UUID.randomUUID();
        repo.insertBusy(id, runId, launchSpec, tokenHash, firstExec, clock.instant(), deadline);
        return id;
    }

    @Transactional
    public boolean hello(UUID id, String tokenHash) {
        return repo.hello(id, tokenHash, clock.instant()) == 1;
    }

    @Transactional
    public Optional<UUID> claim(UUID runId, String launchSpec, UUID execId, String workJson, Instant now) {
        return Optional.ofNullable(repo.claim(runId, launchSpec, execId, workJson, now.minus(FRESHNESS)));
    }

    @Transactional
    public boolean acknowledge(UUID id, String tokenHash, UUID execId, String jobSecretHash) {
        return repo.acknowledge(id, tokenHash, execId, jobSecretHash, clock.instant()) == 1;
    }

    @Transactional
    public void finished(UUID id, UUID execId, boolean ok) {
        repo.finished(id, execId, ok ? "cleaning" : "ended", clock.instant());
    }

    /** Ends a claimed session whose pod never acknowledged the work; false if it did in time. */
    @Transactional
    public boolean abandon(UUID id, UUID execId) {
        return repo.abandon(id, execId, clock.instant()) == 1;
    }

    @Transactional
    public boolean release(UUID id, String tokenHash) {
        return repo.release(id, tokenHash, clock.instant()) == 1;
    }

    @Transactional
    public boolean end(UUID id, String tokenHash) {
        return repo.end(id, tokenHash, clock.instant()) == 1;
    }

    /** Ends the newest session bound to the execution; false when already ended or none. */
    @Transactional
    public boolean endForExecution(UUID runId, UUID execId) {
        return repo.endForExecution(runId, execId, clock.instant()) == 1;
    }

    @Transactional
    public void setPodName(UUID id, String podName) {
        repo.setPodName(id, podName);
    }

    @Transactional
    public void touch(UUID id) {
        repo.touch(id, clock.instant());
    }

    @Transactional
    public void moveDeadline(UUID id, Instant deadline) {
        repo.moveDeadline(id, deadline);
    }

    @Transactional(readOnly = true)
    public Optional<AgentSession> find(UUID id) {
        return repo.findById(id);
    }

    @Transactional(readOnly = true)
    public Optional<AgentSession> findByExecution(UUID runId, UUID execId) {
        return repo.findFirstByWorkflowRunIdAndBoundNodeExecutionIdOrderByCreatedAtDesc(runId, execId);
    }

    @Transactional(readOnly = true)
    public boolean runFinished(UUID runId) {
        return runRepo.findById(runId)
                .map(r -> WorkflowRunStatusGroups.TERMINAL.contains(r.getStatus()))
                .orElse(true);
    }
}
