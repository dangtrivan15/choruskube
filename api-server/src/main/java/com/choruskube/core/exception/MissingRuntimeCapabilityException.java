package com.choruskube.core.exception;

public class MissingRuntimeCapabilityException extends BadRequestException {

    public MissingRuntimeCapabilityException(String nodeLabel, String capability, String runtimeName) {
        super("Node \"" + nodeLabel + "\" needs the agent runtime capability \"" + capability + "\", which runtime \""
                + runtimeName + "\" does not have");
    }
}
