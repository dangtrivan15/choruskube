package com.choruskube.core.repository;

import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.enums.GateStampStatus;
import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface GateStampRepository extends JpaRepository<GateStamp, UUID> {

    Optional<GateStamp> findByIdAndStatus(UUID id, GateStampStatus status);

    Optional<GateStamp> findByIdAndStatusIn(UUID id, Collection<GateStampStatus> statuses);

    /** Holds the row until the transaction ends, so a second finalize of the same approval waits and then sees it done. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT s FROM GateStamp s WHERE s.id = :id")
    Optional<GateStamp> findLockedById(@Param("id") UUID id);

    List<GateStamp> findByWorkflowRunIdAndGateTemplateNodeIdAndStatus(
            UUID workflowRunId, UUID gateTemplateNodeId, GateStampStatus status);

    List<GateStamp> findByStampedNodeExecutionIdAndStatusIn(
            UUID stampedNodeExecutionId, Collection<GateStampStatus> statuses);

    List<GateStamp> findByWorkflowRunIdAndGateTemplateNodeIdAndStatusIn(
            UUID workflowRunId, UUID gateTemplateNodeId, Collection<GateStampStatus> statuses);

    List<GateStamp> findByWorkflowRunIdAndStatusIn(UUID workflowRunId, Collection<GateStampStatus> statuses);

    List<GateStamp> findByWorkflowRunIdOrderByCreatedAtAsc(UUID workflowRunId);

    /**
     * Inserts a {@code finalizing} stamp with a caller-assigned id, bypassing {@code save}/{@code
     * persist}: Hibernate's {@code GenerationType.UUID} strategy on {@link GateStamp#getId()}
     * overwrites a pre-set id on the ORM path, so the orchestrator's deterministic decision id
     * would silently be discarded there.
     */
    @Modifying
    @Query(value = """
                    INSERT INTO gate_stamp
                        (id, workflow_run_id, gate_template_node_id, gate_label, stamped_node_execution_id,
                         feedback, attachment_refs, approved_candidates, stamp_mode, recheck_rounds, status,
                         created_at, updated_at)
                    VALUES
                        (:id, :workflowRunId, :gateTemplateNodeId, :gateLabel, :stampedNodeExecutionId,
                         :feedback, CAST(:attachmentRefs AS jsonb), CAST(:approvedCandidates AS jsonb),
                         :stampMode, 0, 'finalizing', now(), now())
                    """, nativeQuery = true)
    void insertFinalizingWithId(
            @Param("id") UUID id,
            @Param("workflowRunId") UUID workflowRunId,
            @Param("gateTemplateNodeId") UUID gateTemplateNodeId,
            @Param("gateLabel") String gateLabel,
            @Param("stampedNodeExecutionId") UUID stampedNodeExecutionId,
            @Param("feedback") String feedback,
            @Param("attachmentRefs") String attachmentRefs,
            @Param("approvedCandidates") String approvedCandidates,
            @Param("stampMode") String stampMode);
}
