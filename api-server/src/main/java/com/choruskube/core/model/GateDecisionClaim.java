package com.choruskube.core.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

/**
 * A decision claimed on a gate under a caller's claim id. Rows are written only through {@link
 * com.choruskube.core.repository.GateDecisionClaimRepository}'s native insert; this entity exists
 * for read access and cascades with its node execution.
 */
@Entity
@Table(name = "gate_decision_claim")
@IdClass(GateDecisionClaimId.class)
public class GateDecisionClaim {

    @Id
    @Column(name = "node_execution_id", nullable = false)
    private UUID nodeExecutionId;

    @Id
    @Column(name = "claim_id", nullable = false)
    private String claimId;

    @Column(name = "outcome", nullable = false)
    private String outcome;

    @Column(name = "decision", nullable = false)
    private String decision;

    @Column(name = "result")
    private String result;

    @Column(name = "attachment_refs")
    private String attachmentRefs;

    @Column(name = "approval_id")
    private UUID approvalId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected GateDecisionClaim() {}

    public UUID getNodeExecutionId() {
        return nodeExecutionId;
    }

    public String getClaimId() {
        return claimId;
    }

    public String getOutcome() {
        return outcome;
    }

    public String getDecision() {
        return decision;
    }

    public String getResult() {
        return result;
    }

    public String getAttachmentRefs() {
        return attachmentRefs;
    }

    public UUID getApprovalId() {
        return approvalId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
