package com.choruskube.core.runtime;

import java.util.Set;

/** A catalog entry: the runtime's name, the vendor of the model it calls ({@code none} for no model), its capabilities. */
public record AgentRuntime(String name, String modelVendor, Set<RuntimeCapability> capabilities) {

    static final String NO_MODEL = "none";

    public boolean hasModel() {
        return !NO_MODEL.equals(modelVendor);
    }

    public boolean has(RuntimeCapability capability) {
        return capabilities.contains(capability);
    }
}
