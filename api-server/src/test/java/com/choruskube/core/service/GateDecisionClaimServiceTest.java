package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.exception.GateClaimConflictException;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateDecisionClaim;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.GateDecisionClaimRepository;
import com.choruskube.core.repository.GateStampRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.PlatformTransactionManager;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class GateDecisionClaimServiceTest {

    @Mock
    private NodeExecutionClaimService claims;

    @Mock
    private GateRecheckService gateRecheck;

    @Mock
    private GateStampRepository stampRepo;

    @Mock
    private GateDecisionClaimRepository claimRepo;

    @Mock
    private PlatformTransactionManager txManager;

    private GateDecisionClaimService service;

    private final UUID runId = UUID.randomUUID();
    private final UUID templateNodeId = UUID.randomUUID();
    private final UUID taskA = UUID.randomUUID();
    private final UUID waitB = UUID.randomUUID();
    private final UUID approvalId = UUID.randomUUID();
    private NodeExecution gate;
    private GateStamp stamp;

    @BeforeEach
    void setUp() {
        service =
                new GateDecisionClaimService(claims, gateRecheck, stampRepo, claimRepo, new ObjectMapper(), txManager);
        gate = new NodeExecution();
        gate.setId(UUID.randomUUID());
        gate.setWorkflowRunId(runId);
        gate.setTemplateNodeId(templateNodeId);
        stamp = new GateStamp();
        stamp.setId(approvalId);
        when(gateRecheck.begin(any(), any(), any(), any(), any(), any(), any())).thenReturn(stamp);
    }

    @Test
    void plainDecision_claimsTheGateAsRunning_voidsPendingRechecks_recordsTheClaim() {
        when(claims.compareAndSetStatus(gate.getId(), NodeExecutionStatus.awaiting_human, NodeExecutionStatus.running))
                .thenReturn(1);

        GateDecisionClaimService.Claim claim = service.claim(plain("c-1"));

        assertThat(claim)
                .isEqualTo(new GateDecisionClaimService.Claim(
                        "c-1", GateDecisionClaimService.DECIDED, "rereview", "result", "{}", null));
        InOrder order = inOrder(claims, gateRecheck, claimRepo);
        order.verify(claims)
                .compareAndSetStatus(gate.getId(), NodeExecutionStatus.awaiting_human, NodeExecutionStatus.running);
        order.verify(gateRecheck).voidPendingFor(runId, templateNodeId, GateRecheckService.REVIEWER_DECIDED);
        order.verify(claimRepo).insertIfAbsent(gate.getId(), "c-1", "decided", "rereview", "result", "{}", null);
        verify(gateRecheck, never()).begin(any(), any(), any(), any(), any(), any(), any());
        verify(txManager).commit(any());
    }

    @Test
    void approval_recordsTheApprovalWithItsListedDeletions_andTheClaimNamingIt() {
        when(claims.compareAndSetStatus(
                        gate.getId(), NodeExecutionStatus.awaiting_human, NodeExecutionStatus.finalizing))
                .thenReturn(1);

        GateDecisionClaimService.Claim claim = service.claim(approval("c-1"));

        assertThat(claim.outcome()).isEqualTo(GateDecisionClaimService.FINALIZING);
        assertThat(claim.approvalId()).isEqualTo(approvalId);
        assertThat(stamp.getStoryTaskDeletions()).isEqualTo("[\"" + taskA + "\"]");
        assertThat(stamp.getStoryTaskWaits()).isEqualTo("[\"" + waitB + "\"]");
        InOrder order = inOrder(gateRecheck, stampRepo, claimRepo);
        order.verify(gateRecheck).voidPendingFor(runId, templateNodeId, GateRecheckService.REVIEWER_DECIDED);
        order.verify(gateRecheck).voidLeftBehind(runId, templateNodeId, gate.getId());
        order.verify(stampRepo).flush();
        order.verify(gateRecheck).begin(runId, gate, "plan_approval", StampMode.always, "ship it", "{}", null);
        order.verify(stampRepo).save(stamp);
        order.verify(claimRepo)
                .insertIfAbsent(gate.getId(), "c-1", "finalizing", "approved", "ship it", "{}", approvalId);
    }

    @Test
    void repeatedClaimId_answersWithTheRecordedClaim_andWritesNothing() {
        GateDecisionClaim row = recordedApproval("c-1");
        when(claimRepo.findByNodeExecutionIdAndClaimId(gate.getId(), "c-1")).thenReturn(Optional.of(row));

        GateDecisionClaimService.Claim claim = service.claim(approval("c-1"));

        assertThat(claim)
                .isEqualTo(new GateDecisionClaimService.Claim(
                        "c-1", GateDecisionClaimService.FINALIZING, "approved", "ship it", "{}", approvalId));
        verifyNoInteractions(claims, gateRecheck, stampRepo, txManager);
        verify(claimRepo, never()).insertIfAbsent(any(), anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void sameClaimIdTwice_recordsTheDeletionsOnce() {
        when(claims.compareAndSetStatus(any(), any(), any())).thenReturn(1);
        GateDecisionClaim row = recordedApproval("c-1");
        when(claimRepo.findByNodeExecutionIdAndClaimId(gate.getId(), "c-1"))
                .thenReturn(Optional.empty(), Optional.of(row));

        GateDecisionClaimService.Claim first = service.claim(approval("c-1"));
        GateDecisionClaimService.Claim repeat = service.claim(approval("c-1"));

        assertThat(repeat).isEqualTo(first);
        verify(claims, times(1)).compareAndSetStatus(any(), any(), any());
        verify(gateRecheck, times(1)).begin(any(), any(), any(), any(), any(), any(), any());
        verify(stampRepo, times(1)).save(any());
    }

    @Test
    void gateNoLongerAwaiting_withNoClaimUnderTheId_conflictsWithThePathsOwnMessage() {
        when(claims.compareAndSetStatus(any(), any(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.claim(plain("c-1")))
                .isInstanceOf(GateClaimConflictException.class)
                .hasMessage(GateDecisionClaimService.DECISION_CONFLICT);
        assertThatThrownBy(() -> service.claim(approval("c-2")))
                .isInstanceOf(GateClaimConflictException.class)
                .hasMessage(GateDecisionClaimService.APPROVAL_CONFLICT);

        verify(gateRecheck, never()).voidPendingFor(any(), any(), any());
        verify(claimRepo, never()).insertIfAbsent(any(), anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void lostStatusClaim_toAConcurrentRequestUnderTheSameId_answersWithItsClaim() {
        when(claims.compareAndSetStatus(any(), any(), any())).thenReturn(0);
        GateDecisionClaim row = recordedApproval("c-1");
        when(claimRepo.findByNodeExecutionIdAndClaimId(gate.getId(), "c-1"))
                .thenReturn(Optional.empty(), Optional.of(row));

        GateDecisionClaimService.Claim claim = service.claim(approval("c-1"));

        assertThat(claim.approvalId()).isEqualTo(approvalId);
        verify(gateRecheck, never()).begin(any(), any(), any(), any(), any(), any(), any());
    }

    @Test
    void integrityViolation_answeredByARecordedClaim_returnsIt_otherwisePropagates() {
        when(claims.compareAndSetStatus(any(), any(), any())).thenReturn(1);
        DataIntegrityViolationException violation = new DataIntegrityViolationException("duplicate");
        when(stampRepo.save(any())).thenThrow(violation);
        GateDecisionClaim row = recordedApproval("c-1");
        when(claimRepo.findByNodeExecutionIdAndClaimId(gate.getId(), "c-1"))
                .thenReturn(Optional.empty(), Optional.of(row));

        assertThat(service.claim(approval("c-1")).approvalId()).isEqualTo(approvalId);
        assertThatThrownBy(() -> service.claim(approval("c-2"))).isSameAs(violation);
        verify(txManager, times(2)).rollback(any());
    }

    private GateDecisionClaimService.Command plain(String claimId) {
        return new GateDecisionClaimService.Command(runId, gate, claimId, "rereview", "result", "{}", null);
    }

    private GateDecisionClaimService.Command approval(String claimId) {
        return new GateDecisionClaimService.Command(
                runId,
                gate,
                claimId,
                "approved",
                "ship it",
                "{}",
                new GateDecisionClaimService.Finalizing(
                        "plan_approval",
                        StampMode.always,
                        null,
                        new StoryRunTaskService.ListedDeletions(List.of(taskA), List.of(waitB))));
    }

    private GateDecisionClaim recordedApproval(String claimId) {
        GateDecisionClaim row = mock(GateDecisionClaim.class);
        when(row.getClaimId()).thenReturn(claimId);
        when(row.getOutcome()).thenReturn(GateDecisionClaimService.FINALIZING);
        when(row.getDecision()).thenReturn("approved");
        when(row.getResult()).thenReturn("ship it");
        when(row.getAttachmentRefs()).thenReturn("{}");
        when(row.getApprovalId()).thenReturn(approvalId);
        return row;
    }
}
