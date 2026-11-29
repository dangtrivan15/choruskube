package com.choruskube.core.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Timing budget for the Workflow-Update gate-decision path. {@code acceptWindow +
 * workflowTaskTimeout + clockMargin} bounds the wait for Temporal to accept the update;
 * {@code completionBudget} further bounds the wait for the claim step's own result. The two waits
 * run one after the other, so their sum must stay under the 60s reverse-proxy limit a reviewer's
 * request runs behind.
 */
@ConfigurationProperties("choruskube.gate-decision")
public class GateDecisionProperties {

    // Defaults here as well as in application.properties: a context that loads another properties
    // file in its place would otherwise get null windows, and every update-intake decision would fail.
    private Duration acceptWindow = Duration.ofSeconds(10);
    private Duration workflowTaskTimeout = Duration.ofSeconds(10);
    private Duration clockMargin = Duration.ofSeconds(2);
    private Duration completionBudget = Duration.ofSeconds(30);
    private int maxUpdateBytes = 262_144;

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
