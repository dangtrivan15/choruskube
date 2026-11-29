package com.choruskube.core.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Timing budget for the Workflow-Update gate-decision path. {@code acceptWindow +
 * workflowTaskTimeout + clockMargin} bounds the wait for Temporal to accept the update;
 * {@code completionBudget} further bounds the wait for the claim step's own result. Both windows
 * must stay well under the 60s reverse-proxy limit a reviewer's request runs behind.
 */
@ConfigurationProperties("choruskube.gate-decision")
public class GateDecisionProperties {

    private Duration acceptWindow;
    private Duration workflowTaskTimeout;
    private Duration clockMargin;
    private Duration completionBudget;
    private int maxUpdateBytes;

    public Duration getAcceptWindow() {
        return acceptWindow;
    }

    public void setAcceptWindow(Duration acceptWindow) {
        this.acceptWindow = acceptWindow;
    }

    public Duration getWorkflowTaskTimeout() {
        return workflowTaskTimeout;
    }

    public void setWorkflowTaskTimeout(Duration workflowTaskTimeout) {
        this.workflowTaskTimeout = workflowTaskTimeout;
    }

    public Duration getClockMargin() {
        return clockMargin;
    }

    public void setClockMargin(Duration clockMargin) {
        this.clockMargin = clockMargin;
    }

    public Duration getCompletionBudget() {
        return completionBudget;
    }

    public void setCompletionBudget(Duration completionBudget) {
        this.completionBudget = completionBudget;
    }

    public int getMaxUpdateBytes() {
        return maxUpdateBytes;
    }

    public void setMaxUpdateBytes(int maxUpdateBytes) {
        this.maxUpdateBytes = maxUpdateBytes;
    }
}
