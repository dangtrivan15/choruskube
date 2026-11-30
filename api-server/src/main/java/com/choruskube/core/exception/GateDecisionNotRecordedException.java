package com.choruskube.core.exception;

/**
 * A gate-decision Update could not be confirmed accepted or completed by Temporal (rejected as
 * expired, a bounded wait elapsed with nothing recorded, or the workflow could not be reached).
 * Nothing was written, so the caller is told to decide again rather than retry blindly.
 */
public class GateDecisionNotRecordedException extends RuntimeException {

    public GateDecisionNotRecordedException(String message) {
        super(message);
    }
}
