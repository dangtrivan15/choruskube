package com.choruskube.core.repository;

import com.choruskube.core.model.StoryRunTask;
import com.choruskube.core.model.StoryRunTaskId;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface StoryRunTaskRepository extends JpaRepository<StoryRunTask, StoryRunTaskId> {

    List<StoryRunTask> findByRunId(UUID runId);

    boolean existsByRunId(UUID runId);

    List<StoryRunTask> findByTaskIdIn(Collection<UUID> taskIds);

    /** Holds the row until the transaction ends, so two moves of one Task serialise. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from StoryRunTask s where s.runId = :runId and s.taskId = :taskId")
    Optional<StoryRunTask> findLocked(@Param("runId") UUID runId, @Param("taskId") UUID taskId);

    /**
     * True when a run in one of {@code live} statuses lists the Task. The explicit deletedAt test is
     * kept deliberately, although the run's {@code @SQLRestriction} already applies it.
     */
    @Query("select count(s) > 0 from StoryRunTask s, WorkflowRun r"
            + " where s.taskId = :taskId and r.id = s.runId and r.deletedAt is null and r.status in :live")
    boolean existsInLiveRun(@Param("taskId") UUID taskId, @Param("live") Collection<WorkflowRunStatus> live);

    /**
     * The rows that runs in one of {@code live} statuses hold for the Tasks, newest run first. The
     * explicit deletedAt test is kept deliberately, although the run's {@code @SQLRestriction}
     * already applies it.
     */
    @Query("select s from StoryRunTask s, WorkflowRun r"
            + " where s.taskId in :taskIds and r.id = s.runId and r.deletedAt is null and r.status in :live"
            + " order by r.createdAt desc, r.id desc")
    List<StoryRunTask> findInLiveRuns(
            @Param("taskIds") Collection<UUID> taskIds, @Param("live") Collection<WorkflowRunStatus> live);
}
