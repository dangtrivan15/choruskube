package com.choruskube.core.service;

import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.dto.StoryTaskPlan;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.ObjectReader;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * Reads the {@code story_tasks.json} a Story run's plan gate approves: the copy of the most recently
 * completed producer among the gate's required artifacts that wrote one.
 */
@Service
public class StoryTaskPlanResolver {

    static final String FILENAME = "story_tasks.json";

    private final ArtifactResolutionService artifactResolutionService;
    private final ArtifactService artifactService;
    private final NodeExecutionRepository nodeExecutionRepository;
    // Strict, since a misread plan keeps fewer Tasks and approving it deletes the rest.
    private final ObjectReader planReader;

    public StoryTaskPlanResolver(
            ArtifactResolutionService artifactResolutionService,
            ArtifactService artifactService,
            ObjectMapper objectMapper,
            NodeExecutionRepository nodeExecutionRepository) {
        this.artifactResolutionService = artifactResolutionService;
        this.artifactService = artifactService;
        this.nodeExecutionRepository = nodeExecutionRepository;
        this.planReader = objectMapper
                .readerFor(StoryTaskPlan.class)
                .with(
                        DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
                        DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    }

    /**
     * The gate's plan; empty when no completed producer wrote the file.
     *
     * @throws IllegalArgumentException when the newest copy cannot be fetched or read as a plan
     */
    public Optional<StoryTaskPlan> resolve(UUID runId, UUID gateTemplateNodeId) {
        return resolve(runId, artifactResolutionService.resolveRequiredArtifacts(gateTemplateNodeId, runId));
    }

    /**
     * {@link #resolve(UUID, UUID)} against the gate's required artifacts a caller already resolved.
     *
     * @throws IllegalArgumentException when the newest copy cannot be fetched or read as a plan
     */
    public Optional<StoryTaskPlan> resolve(UUID runId, List<ResolvedArtifactGroup> required) {
        if (required == null) {
            return Optional.empty();
        }
        for (ResolvedArtifactGroup producer :
                ArtifactProducers.newestWriting(FILENAME, required, nodeExecutionRepository)) {
            String content;
            try {
                content = artifactService.getArtifactContent(runId, producer.nodeExecutionId(), FILENAME);
            } catch (NotFoundException e) {
                // A producer that wrote no plan leaves an older producer's copy current.
                continue;
            } catch (RuntimeException e) {
                throw new IllegalArgumentException(FILENAME + " could not be fetched", e);
            }
            // Never fall back past an unreadable newest copy: it replaced every older one.
            return Optional.of(parse(content));
        }
        return Optional.empty();
    }

    private StoryTaskPlan parse(String content) {
        StoryTaskPlan plan;
        try {
            plan = planReader.readValue(content);
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException(FILENAME + " is not a readable plan", e);
        }
        if (plan == null) {
            throw new IllegalArgumentException(FILENAME + " holds no plan");
        }
        return plan;
    }
}
