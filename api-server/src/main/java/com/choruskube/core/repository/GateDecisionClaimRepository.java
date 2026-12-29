package com.choruskube.core.repository;

import com.choruskube.core.model.GateDecisionClaim;
import com.choruskube.core.model.GateDecisionClaimId;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface GateDecisionClaimRepository extends JpaRepository<GateDecisionClaim, GateDecisionClaimId> {

    Optional<GateDecisionClaim> findByNodeExecutionIdAndClaimId(UUID nodeExecutionId, String claimId);

    /**
     * Records a claim, or nothing if the gate already has one under this claim id. Runs in the
     * caller's transaction, beside the status claim it records.
     *
     * @return {@code 1} on a fresh claim id, {@code 0} on a repeat
     */
    @Modifying
    @Query(
            value = "INSERT INTO gate_decision_claim "
                    + "(node_execution_id, claim_id, outcome, decision, result, attachment_refs, approval_id) "
                    + "VALUES (:nodeExecutionId, :claimId, :outcome, :decision, :result, :attachmentRefs, :approvalId) "
                    + "ON CONFLICT (node_execution_id, claim_id) DO NOTHING",
            nativeQuery = true)
    int insertIfAbsent(
            @Param("nodeExecutionId") UUID nodeExecutionId,
            @Param("claimId") String claimId,
            @Param("outcome") String outcome,
            @Param("decision") String decision,
            @Param("result") String result,
            @Param("attachmentRefs") String attachmentRefs,
            @Param("approvalId") UUID approvalId);
}
