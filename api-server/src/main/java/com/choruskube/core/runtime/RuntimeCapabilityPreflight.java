package com.choruskube.core.runtime;

import com.choruskube.core.exception.MissingRuntimeCapabilityException;
import com.choruskube.core.service.GraphSnapshotBuilder;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Refuses a run whose template has an agent node needing a capability the run's runtime lacks. */
@Component
public class RuntimeCapabilityPreflight {

    private final GraphSnapshotBuilder snapshotBuilder;

    public RuntimeCapabilityPreflight(GraphSnapshotBuilder snapshotBuilder) {
        this.snapshotBuilder = snapshotBuilder;
    }

    public void check(UUID graphTemplateId, AgentRuntime runtime) {
        for (GraphSnapshotBuilder.NodeRuntimeRequirement node :
                snapshotBuilder.agentNodeRequirements(graphTemplateId)) {
            for (RuntimeCapability capability : node.required()) {
                if (!runtime.has(capability)) {
                    throw new MissingRuntimeCapabilityException(node.label(), capability.wire(), runtime.name());
                }
            }
        }
    }
}
