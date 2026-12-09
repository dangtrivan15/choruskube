package com.choruskube.core.exception;

public class UnknownAgentRuntimeException extends BadRequestException {

    public UnknownAgentRuntimeException(String name) {
        super("Unknown agent runtime '" + name + "'");
    }
}
