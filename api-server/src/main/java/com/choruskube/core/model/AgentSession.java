package com.choruskube.core.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import org.hibernate.annotations.Immutable;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

/** One warm agent pod. Read-only here: every state change goes through compare-and-set updates. */
@Entity
@Immutable
@Table(name = "agent_session")
public class AgentSession {

    @Id
    private UUID id;

    @Column(name = "workflow_run_id", nullable = false)
    private UUID workflowRunId;

    @Column(name = "launch_spec", nullable = false)
    private String launchSpec;

    @Column(name = "pod_name")
    private String podName;

    @Column(nullable = false)
    private String state;

    @Column(nullable = false)
    private boolean hello;

    @Column(name = "bound_node_execution_id")
    private UUID boundNodeExecutionId;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(columnDefinition = "jsonb")
    private String work;

    @Column(name = "work_acknowledged", nullable = false)
    private boolean workAcknowledged;

    @Column(name = "work_secret_hash")
    private String workSecretHash;

    @Column(name = "token_hash", nullable = false)
    private String tokenHash;

    @Column(name = "last_seen_at", nullable = false)
    private Instant lastSeenAt;

    @Column(name = "idle_since")
    private Instant idleSince;

    @Column(name = "deadline_at", nullable = false)
    private Instant deadlineAt;

    @Column(name = "created_at", nullable = false, insertable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "ended_at")
    private Instant endedAt;

    public UUID getId() {
        return id;
    }

    public UUID getWorkflowRunId() {
        return workflowRunId;
    }

    public String getLaunchSpec() {
        return launchSpec;
    }

    public String getPodName() {
        return podName;
    }

    public String getState() {
        return state;
    }

    public boolean isHello() {
        return hello;
    }

    public UUID getBoundNodeExecutionId() {
        return boundNodeExecutionId;
    }

    public String getWork() {
        return work;
    }

    public boolean isWorkAcknowledged() {
        return workAcknowledged;
    }

    public String getWorkSecretHash() {
        return workSecretHash;
    }

    public String getTokenHash() {
        return tokenHash;
    }

    public Instant getLastSeenAt() {
        return lastSeenAt;
    }

    public Instant getIdleSince() {
        return idleSince;
    }

    public Instant getDeadlineAt() {
        return deadlineAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getEndedAt() {
        return endedAt;
    }
}
