package com.choruskube.core;

import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;

/** Test fixtures that finish a hand-built template: an End node and the end edge that reaches it. */
public final class TemplateEnds {

    private TemplateEnds() {}

    public static TemplateNode endAfter(
            TemplateNodeRepository nodes,
            TemplateEdgeRepository edges,
            GraphTemplate template,
            TemplateNode from,
            String condition) {
        TemplateNode end = new TemplateNode();
        end.setGraphTemplateId(template.getId());
        end.setNodeDefinitionId(from.getNodeDefinitionId());
        end.setLabel("end");
        end.setConfigOverrides("{\"end\": true}");
        end = nodes.save(end);

        TemplateEdge edge = new TemplateEdge();
        edge.setGraphTemplateId(template.getId());
        edge.setSourceNodeId(from.getId());
        edge.setTargetNodeId(end.getId());
        edge.setCondition(condition);
        edge.setKind(EdgeKind.end);
        edges.save(edge);
        return end;
    }
}
