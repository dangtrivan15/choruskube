package com.choruskube.core.service;

import com.choruskube.core.dto.ResolvedArtifactEntry;
import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.repository.NodeExecutionRepository;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Picks, among a node's required artifacts, the producers that wrote one file, newest first. */
final class ArtifactProducers {

    private ArtifactProducers() {}

    /**
     * The executions among {@code groups} that wrote {@code filename}, the most recently completed
     * first; the stable sort keeps declaration order for ties.
     */
    static List<ResolvedArtifactGroup> newestWriting(
            String filename, List<ResolvedArtifactGroup> groups, NodeExecutionRepository execRepo) {
        List<ResolvedArtifactGroup> producers = groups.stream()
                .filter(g -> g.nodeExecutionId() != null)
                .filter(g ->
                        g.artifacts().stream().map(ResolvedArtifactEntry::name).anyMatch(filename::equals))
                .toList();
        if (producers.size() < 2) {
            return producers;
        }
        Map<UUID, Instant> completedAt = new HashMap<>();
        for (NodeExecution exec : execRepo.findAllById(
                producers.stream().map(ResolvedArtifactGroup::nodeExecutionId).toList())) {
            if (exec.getCompletedAt() != null) {
                completedAt.put(exec.getId(), exec.getCompletedAt());
            }
        }
        List<ResolvedArtifactGroup> sorted = new ArrayList<>(producers);
        sorted.sort(Comparator.comparing(
                (ResolvedArtifactGroup g) -> completedAt.get(g.nodeExecutionId()),
                Comparator.nullsLast(Comparator.<Instant>reverseOrder())));
        return sorted;
    }
}
