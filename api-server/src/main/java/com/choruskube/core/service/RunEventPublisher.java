package com.choruskube.core.service;

import com.choruskube.core.dto.AutopilotStatusResponse;
import com.choruskube.core.dto.DependencyEdgeResponse;
import com.choruskube.core.dto.RoadmapItemEvent;
import com.choruskube.core.dto.RunEvent;
import com.choruskube.core.event.OrgScopedFeedPublisher;
import java.util.UUID;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
public class RunEventPublisher {

    private final SimpMessagingTemplate messagingTemplate;
    private final OrgScopedFeedPublisher feedPublisher;

    public RunEventPublisher(SimpMessagingTemplate messagingTemplate, OrgScopedFeedPublisher feedPublisher) {
        this.messagingTemplate = messagingTemplate;
        this.feedPublisher = feedPublisher;
    }

    /**
     * After commit, because a run finishing also closes its Task in the same transaction: announced
     * early, a client refetching on this event can read the run as still open, or as finished when
     * the finish then rolls back.
     */
    public void publishRunStatusChanged(UUID runId, String status) {
        publishAfterCommit(() -> {
            RunEvent event = new RunEvent("run_status_changed", runId, null, status);
            messagingTemplate.convertAndSend("/topic/runs/" + runId, event);

            if ("cancelled".equals(status) || "failed".equals(status) || "blocked".equals(status)) {
                feedPublisher.pendingGatesChanged(runId, event);
            }

            if ("completed".equals(status)
                    || "failed".equals(status)
                    || "cancelled".equals(status)
                    || "blocked".equals(status)) {
                RoadmapItemEvent bridgeEvent = new RoadmapItemEvent("run_status_changed", null, status);
                feedPublisher.roadmapItemChanged("workflow_run", runId, bridgeEvent);
            }
        });
    }

    /** After commit, so a page refetching on it already reads the run's recorded expiry. */
    public void publishRunArtifactsExpired(UUID runId) {
        publishAfterCommit(() -> messagingTemplate.convertAndSend(
                "/topic/runs/" + runId, new RunEvent("run_artifacts_expired", runId, null, null)));
    }

    /** After commit, so a page refetching on it already reads the stored states. */
    public void publishEdgeStatesChanged(UUID runId) {
        publishAfterCommit(() -> messagingTemplate.convertAndSend(
                "/topic/runs/" + runId, new RunEvent("edge_states_changed", runId, null, null)));
    }

    /** After commit, so a page refetching on it already reads the moved Task. */
    public void publishStoryTasksChanged(UUID runId) {
        publishAfterCommit(() -> messagingTemplate.convertAndSend(
                "/topic/runs/" + runId, new RunEvent("story_tasks_changed", runId, null, null)));
    }

    /**
     * After commit, on the roadmap feed: a Task's row in a live story run moved to {@code state}, or
     * is gone ({@code "removed"}). No toast maps this item type with these statuses, and none may:
     * every move of every Task would raise one.
     */
    public void publishTaskStoryRunChanged(UUID taskId, String state) {
        RoadmapItemEvent event = new RoadmapItemEvent("task_story_run_changed", taskId, state);
        publishAfterCommit(() -> feedPublisher.roadmapItemChanged("task", taskId, event));
    }

    /**
     * Publishes a roadmap-item change for an Epic, Story, or Task. {@code itemType} is one of
     * "epic"/"story"/"task" and doubles as the resource-type key the feed is scoped
     * by; the payload's own {@code itemType} field is {@code itemType + "_changed"}.
     */
    public void publishRoadmapItemChanged(String itemType, UUID itemId, String status) {
        RoadmapItemEvent event = new RoadmapItemEvent(itemType + "_changed", itemId, status);
        publishAfterCommit(() -> feedPublisher.roadmapItemChanged(itemType, itemId, event));
    }

    /**
     * Publishes a "blocking" dependency-edge change (create or delete; {@code status} is e.g.
     * {@code "created"}/{@code "deleted"}, mirroring the literal {@code "deleted"} status {@link
     * #publishRoadmapItemChanged} is passed on Epic/Story/Task delete). The payload's own {@code
     * itemType} is {@code "dependency_changed"}, but — unlike {@link #publishRoadmapItemChanged},
     * which uses its own {@code itemType} argument as both the payload field and the scoping key —
     * a dependency edge has no resource type of its own to scope by. The scoping/routing key is
     * therefore the BLOCKED item's existing type/id: a caller must already be authorized to read
     * the blocked item to see that it just became (un)blocked.
     */
    public void publishDependencyChanged(DependencyEdgeResponse edge, String status) {
        RoadmapItemEvent event = new RoadmapItemEvent("dependency_changed", edge.id(), status);
        publishAfterCommit(() -> feedPublisher.roadmapItemChanged(edge.blockedItemType(), edge.blockedItemId(), event));
    }

    // Roadmap-item broadcasts must fire only after the DB commit: a subscriber refetches on
    // receipt, so sending inside the writing transaction lets that read beat the commit and cache
    // pre-commit state, leaving the UI stale until an unrelated event happens to refresh it. Falls
    // through to an immediate send when no transaction is active (callers outside a tx boundary).
    private void publishAfterCommit(Runnable send) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    send.run();
                }
            });
        } else {
            send.run();
        }
    }

    /**
     * Publishes the Autopilot's new status. Delegates to the org-scoping seam rather than calling
     * {@code convertAndSend} directly — publishing straight to {@code /topic/autopilot} would work
     * in single-tenant core while broadcasting one org's Autopilot state to every subscriber
     * downstream, and the UI subscribes to the resolved destination.
     *
     * <p>The whole status is the payload, not a bare signal: this is published from inside the
     * tick's transaction, so a subscriber that responded by refetching could read the state the
     * tick has not committed yet.
     */
    public void publishAutopilotChanged(UUID autopilotId, AutopilotStatusResponse status) {
        feedPublisher.autopilotChanged(autopilotId, status);
    }

    public void publishNodeStatusChanged(UUID runId, UUID nodeExecutionId, String status) {
        RunEvent event = new RunEvent("node_status_changed", runId, nodeExecutionId, status);
        messagingTemplate.convertAndSend("/topic/runs/" + runId, event);

        if ("awaiting_human".equals(status)
                || "finalizing".equals(status)
                || "completed".equals(status)
                || "failed".equals(status)
                || "invalidated".equals(status)
                || "signaled".equals(status)) {
            feedPublisher.pendingGatesChanged(runId, event);
        }
    }

    public void publishNodeLogsUpdated(UUID runId, UUID nodeExecutionId) {
        RunEvent event = new RunEvent("node_logs_updated", runId, nodeExecutionId, null);
        messagingTemplate.convertAndSend("/topic/runs/" + runId, event);
    }

    public void publishPullRequestCreated(UUID runId) {
        RunEvent event = new RunEvent("run_pull_request_created", runId, null, null);
        messagingTemplate.convertAndSend("/topic/runs/" + runId, event);
        feedPublisher.pendingGatesChanged(runId, event);
    }
}
