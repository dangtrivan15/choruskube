package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;

class GateDecisionUpdateTimingTest {

    @Test
    void theApiWaitsOutAWorkflowTaskThatStartedBeforeAcceptBy_beforeSayingNothingWasRecorded() {
        assertThat(RunService.UPDATE_ACCEPT_GRACE)
                .isGreaterThan(RunService.UPDATE_WORKFLOW_TASK_TIMEOUT)
                .isEqualTo(Duration.ofSeconds(12));
    }

    @Test
    void everyReplyLeavesBeforeTheProxysTimeout() {
        Duration lastAccept = RunService.UPDATE_ACCEPT_WAIT.plus(RunService.UPDATE_ACCEPT_GRACE);
        assertThat(lastAccept).isLessThan(RunService.UPDATE_REPLY_BUDGET);
        assertThat(RunService.UPDATE_REPLY_BUDGET).isLessThan(Duration.ofSeconds(60));
    }
}
