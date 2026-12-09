package com.choruskube.core.exception;

public class UnknownAgentRuntimeException extends BadRequestException {

    public UnknownAgentRuntimeException(String name) {
        super("Unknown agent runtime '" + name + "'");
    }

    public UnknownAgentRuntimeException(String projectName, String runtimeName) {
        super("Project '" + projectName + "' names agent runtime '" + runtimeName
                + "', which this installation does not offer");
    }
}
