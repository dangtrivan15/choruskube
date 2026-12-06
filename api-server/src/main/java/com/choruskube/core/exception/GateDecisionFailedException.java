package com.choruskube.core.exception;

/** The claim step itself failed inside the workflow, surfaced as the Update's own failure. */
public class GateDecisionFailedException extends RuntimeException {

    public GateDecisionFailedException(String message) {
        super(message);
    }
}
