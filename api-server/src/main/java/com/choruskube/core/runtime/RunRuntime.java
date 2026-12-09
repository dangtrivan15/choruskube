package com.choruskube.core.runtime;

/** The runtime a run was started with, as its inputs recorded it; it need not still be in the catalog. */
public record RunRuntime(String name, String modelVendor) {

    public boolean hasModel() {
        return !AgentRuntime.NO_MODEL.equals(modelVendor);
    }
}
