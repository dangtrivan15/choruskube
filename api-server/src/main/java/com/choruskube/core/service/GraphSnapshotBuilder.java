package com.choruskube.core.service;

import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.RepoGroup;
import com.choruskube.core.model.RepoGroupDependency;
import com.choruskube.core.model.RuntimeRequirements;
import com.choruskube.core.model.SoftwareProject;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.RepoGroupDependencyRepository;
import com.choruskube.core.repository.SoftwareProjectRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.runtime.RuntimeCapability;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.Nullable;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class GraphSnapshotBuilder {

    private static final Logger logger = LoggerFactory.getLogger(GraphSnapshotBuilder.class);

    private final TemplateNodeRepository templateNodeRepo;
    private final NodeDefinitionRepository nodeDefRepo;
    private final TemplateEdgeRepository edgeRepo;
    private final GitRepoRepository gitRepoRepo;
    private final GraphTemplateRepository graphTemplateRepo;
    private final SoftwareProjectRepository softwareProjectRepo;
    private final ObjectMapper objectMapper;
    private final DecisionOptionsResolver decisionOptionsResolver;
    private final RepoGroupDependencyRepository repoGroupDependencyRepo;

    public GraphSnapshotBuilder(
            TemplateNodeRepository templateNodeRepo,
            NodeDefinitionRepository nodeDefRepo,
            TemplateEdgeRepository edgeRepo,
            GitRepoRepository gitRepoRepo,
            GraphTemplateRepository graphTemplateRepo,
            SoftwareProjectRepository softwareProjectRepo,
            ObjectMapper objectMapper,
            DecisionOptionsResolver decisionOptionsResolver,
            RepoGroupDependencyRepository repoGroupDependencyRepo) {
        this.templateNodeRepo = templateNodeRepo;
        this.nodeDefRepo = nodeDefRepo;
        this.edgeRepo = edgeRepo;
        this.gitRepoRepo = gitRepoRepo;
        this.graphTemplateRepo = graphTemplateRepo;
        this.softwareProjectRepo = softwareProjectRepo;
        this.objectMapper = objectMapper;
        this.decisionOptionsResolver = decisionOptionsResolver;
        this.repoGroupDependencyRepo = repoGroupDependencyRepo;
    }

    private JsonNode parseJsonField(String json, String fallback) {
        try {
            return objectMapper.readTree(json != null && !json.isBlank() ? json : fallback);
        } catch (Exception e) {
            try {
                return objectMapper.readTree(fallback);
            } catch (Exception ex) {
                return objectMapper.createObjectNode();
            }
        }
    }

    /**
     * Builds a graph snapshot on-demand for an existing workflow run.
     * Uses the pinned graphTemplateId to ensure stable node IDs
     * across template version changes.
     */
    @Transactional(readOnly = true)
    public String buildSnapshotForRun(WorkflowRun run) {
        UUID templateId = run.getGraphTemplateId();

        List<TemplateEdge> edges = edgeRepo.findByGraphTemplateId(templateId);

        return buildSnapshot(templateId, edges, parseInputs(run));
    }

    /**
     * The run's repositories, in the same order {@link #buildSnapshotForRun} would put them in the
     * snapshot's {@code repos} array — shared with {@link
     * com.choruskube.core.credential.GitHubTokenScopeResolver} so "the run's repositories" has one
     * definition.
     */
    @Transactional(readOnly = true)
    public List<GitRepo> reposForRun(WorkflowRun run) {
        return resolveGitRepos(run.getGraphTemplateId(), parseInputs(run)).repos();
    }

    private Map<String, Object> parseInputs(WorkflowRun run) {
        try {
            return objectMapper.readValue(run.getInputs(), new TypeReference<>() {});
        } catch (Exception e) {
            return Map.of();
        }
    }

    @Transactional(readOnly = true)
    public String buildSnapshot(UUID graphTemplateId, List<TemplateEdge> edges, Map<String, Object> inputs) {
        ResolvedRepos resolved = resolveGitRepos(graphTemplateId, inputs);
        List<GitRepo> repos = resolved.repos();
        SoftwareProject project = resolved.project();
        GitRepo gitRepo = repos.isEmpty() ? null : repos.get(0);

        List<TemplateNode> templateNodes = templateNodeRepo.findByGraphTemplateId(graphTemplateId);

        // Extract secrets: prefer git repo's secrets, fall back to inputs
        JsonNode secretsFromInputs = null;
        if (gitRepo != null) {
            secretsFromInputs = parseJsonField(gitRepo.getSecrets(), "[]");
        } else if (inputs != null && inputs.containsKey("secrets")) {
            secretsFromInputs = objectMapper.valueToTree(inputs.get("secrets"));
        }

        ArrayNode nodesArray = objectMapper.createArrayNode();
        for (TemplateNode tn : templateNodes) {
            NodeDefinition nd = nodeDefRepo
                    .findById(tn.getNodeDefinitionId())
                    .orElseThrow(() -> new RuntimeException("NodeDefinition not found: " + tn.getNodeDefinitionId()));

            ObjectNode node = objectMapper.createObjectNode();
            node.put("template_node_id", tn.getId().toString());
            node.put("label", tn.getLabel());
            node.put("executor_type", nd.getExecutorType().name());
            node.put("image", nd.getImage());
            node.put("prompt_template", nd.getPromptTemplate());
            node.put("model", nd.getModel());
            node.set("input_spec", parseJsonField(nd.getInputSpec(), "{}"));
            node.set("output_spec", parseJsonField(nd.getOutputSpec(), "{}"));
            node.put("timeout_seconds", nd.getTimeoutSeconds());
            if (secretsFromInputs != null && ExecutorType.ai.equals(nd.getExecutorType())) {
                node.set("secrets", secretsFromInputs);
            } else {
                node.set("secrets", parseJsonField(nd.getSecrets(), "[]"));
            }
            node.set("skills", parseJsonField(nd.getSkills(), "[]"));
            node.put("is_entrypoint", tn.isEntrypoint());

            try {
                JsonNode overrides = objectMapper.readTree(tn.getConfigOverrides());
                overrides.fields().forEachRemaining(entry -> {
                    node.set(entry.getKey(), entry.getValue());
                });
            } catch (Exception e) {
                // empty or invalid overrides
            }

            if (tn.getConfigOverrides() != null && !tn.getConfigOverrides().isBlank()) {
                try {
                    JsonNode rawOverrides = objectMapper.readTree(tn.getConfigOverrides());
                    node.set("config_overrides", rawOverrides);
                } catch (Exception e) {
                    // invalid JSON
                }
            }

            nodesArray.add(node);
        }

        ArrayNode edgesArray = objectMapper.createArrayNode();
        for (TemplateEdge te : edges) {
            ObjectNode edge = objectMapper.createObjectNode();
            edge.put("template_edge_id", te.getId().toString());
            edge.put("source_node_id", te.getSourceNodeId().toString());
            edge.put("target_node_id", te.getTargetNodeId().toString());
            edge.put("condition", te.getCondition());
            edge.put("kind", te.getKind() == null ? null : te.getKind().name());
            edgesArray.add(edge);
        }

        // Attach each node's server-resolved decision options — the union of its outgoing edge
        // conditions and its terminal_decisions config (DecisionOptionsResolver). This is the same
        // resolver the Approvals/pending-gates endpoint uses, so the run-detail sidebar can render
        // gates (like the Roadmap Provisioner's edge-less "approved" path) without re-deriving the
        // rule itself and drifting from the server's answer.
        //
        // resolve() reads the whole snapshot (it must see every node to answer the Supervisor
        // rules), but we are still building it — so hand it a wrapper over the arrays as they
        // stand. Both are fully populated by this point, including executor_type and
        // config_overrides, so the wrapper is a faithful stand-in. Built once, not per node.
        ObjectNode resolverView = objectMapper.createObjectNode();
        resolverView.set("nodes", nodesArray);
        resolverView.set("edges", edgesArray);
        for (JsonNode nodeNode : nodesArray) {
            ObjectNode node = (ObjectNode) nodeNode;
            UUID nodeId = UUID.fromString(node.get("template_node_id").asText());
            List<String> decisionOptions = decisionOptionsResolver.resolve(resolverView, nodeId);
            ArrayNode decisionOptionsArray = objectMapper.createArrayNode();
            decisionOptions.forEach(decisionOptionsArray::add);
            node.set("decision_options", decisionOptionsArray);
        }

        // Resolve enable_docker from SoftwareProject (preferred) or GitRepo
        boolean enableDocker;
        if (project != null) {
            enableDocker = project.getRuntimeRequirements().enableDocker();
        } else if (gitRepo != null) {
            enableDocker = gitRepo.isEnableDocker();
        } else if (inputs != null && inputs.containsKey("enable_docker")) {
            enableDocker = Boolean.parseBoolean(inputs.get("enable_docker").toString());
        } else {
            enableDocker = false;
        }

        ObjectNode snapshot = objectMapper.createObjectNode();
        snapshot.set("nodes", nodesArray);
        snapshot.set("edges", edgesArray);
        snapshot.put("enable_docker", enableDocker);

        RuntimeRequirements runtime = project != null
                ? project.getRuntimeRequirements()
                : (gitRepo != null ? gitRepo.getRuntimeRequirements() : null);
        if (runtime != null) {
            putIfPresent(snapshot, "dind_image", runtime.dindImage());
            putIfPresent(snapshot, "agent_memory_request", runtime.agentMemoryRequest());
            putIfPresent(snapshot, "dind_memory_request", runtime.dindMemoryRequest());
        }

        // Inject repo fields into inputs so {run.*} template variables still resolve
        Map<String, Object> enrichedInputs = new HashMap<>();
        if (inputs != null) {
            enrichedInputs.putAll(inputs);
        }
        if (gitRepo != null) {
            enrichedInputs.put("repo_url", gitRepo.getUrl());
            if (gitRepo.getTestCommand() != null) {
                enrichedInputs.put("test_command", gitRepo.getTestCommand());
            }
            if (gitRepo.getAgentImage() != null) {
                enrichedInputs.put("agent_image", gitRepo.getAgentImage());
            }
        }
        // SoftwareProject's image is the source of truth for software_project_id inputs
        // (RepoGroup uses group-level image, not first member's).
        if (project != null) {
            String projectImage = project.getRuntimeRequirements().agentImage();
            if (projectImage != null) {
                enrichedInputs.put("agent_image", projectImage);
            } else {
                enrichedInputs.remove("agent_image");
            }
        }
        if (!enrichedInputs.isEmpty()) {
            snapshot.set("inputs", objectMapper.valueToTree(enrichedInputs));
        }

        Map<UUID, List<UUID>> dependsOn = Map.of();
        if (project instanceof RepoGroup group) {
            snapshot.put("test_affected_only", group.isTestAffectedOnly());
            dependsOn = dependenciesByRepo(group.getId());
        }

        if (!repos.isEmpty()) {
            ArrayNode reposArray = objectMapper.createArrayNode();
            for (GitRepo r : repos) {
                ObjectNode repoNode = objectMapper.createObjectNode();
                repoNode.put("id", r.getId().toString());
                repoNode.put("url", r.getUrl());
                repoNode.put("name", deriveRepoName(r.getUrl()));
                if (r.getTestCommand() != null) {
                    repoNode.put("test_command", r.getTestCommand());
                }
                if (r.getAgentImage() != null) {
                    repoNode.put("agent_image", r.getAgentImage());
                }
                List<UUID> dependencyIds = dependsOn.getOrDefault(r.getId(), List.of());
                if (!dependencyIds.isEmpty()) {
                    ArrayNode dependsOnNames = repoNode.putArray("depends_on");
                    // Snapshot order, so the names are stable and match repos[].name.
                    for (GitRepo candidate : repos) {
                        if (dependencyIds.contains(candidate.getId())) {
                            dependsOnNames.add(deriveRepoName(candidate.getUrl()));
                        }
                    }
                }
                reposArray.add(repoNode);
            }
            snapshot.set("repos", reposArray);
        }

        try {
            return objectMapper.writeValueAsString(snapshot);
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize graph snapshot", e);
        }
    }

    /**
     * Scans the template's input schema for software_project_id and git_repo fields.
     * Returns an ordered list of resolved GitRepo entities, plus the SoftwareProject (if any) for
     * runtime-requirement overrides.
     */
    private ResolvedRepos resolveGitRepos(UUID graphTemplateId, Map<String, Object> inputs) {
        if (inputs == null) return new ResolvedRepos(List.of(), null);

        GraphTemplate template = graphTemplateRepo.findById(graphTemplateId).orElse(null);
        if (template != null && template.getInputSchema() != null) {
            try {
                JsonNode schema = objectMapper.readTree(template.getInputSchema());
                if (schema.isArray()) {
                    for (JsonNode field : schema) {
                        String type = field.path("type").asText("");
                        String name = field.path("name").asText("");
                        if ("software_project_id".equals(type) && inputs.containsKey(name)) {
                            try {
                                UUID projectId =
                                        UUID.fromString(inputs.get(name).toString());
                                SoftwareProject project =
                                        softwareProjectRepo.findById(projectId).orElse(null);
                                if (project != null) {
                                    return new ResolvedRepos(project.resolveRepos(), project);
                                }
                            } catch (IllegalArgumentException e) {
                                // invalid UUID — fall through to other branches
                            }
                        }
                    }
                }
            } catch (Exception e) {
                logger.warn(
                        "Failed to resolve git repos from input schema for template {}: {}",
                        graphTemplateId,
                        e.getMessage());
            }
        }

        // Legacy single-repo fallback
        GitRepo single = resolveGitRepo(inputs);
        if (single != null) return new ResolvedRepos(List.of(single), null);
        return new ResolvedRepos(List.of(), null);
    }

    /**
     * The software project {@link #resolveGitRepos} would pick for these inputs, or null when none applies.
     * A legacy {@code git_repo_id} input resolves to that repo, which is the project whose image the run uses.
     */
    @Nullable
    @Transactional(readOnly = true)
    public SoftwareProject projectFor(UUID graphTemplateId, Map<String, Object> inputs) {
        ResolvedRepos resolved = resolveGitRepos(graphTemplateId, inputs);
        if (resolved.project() != null) return resolved.project();
        return resolved.repos().isEmpty() ? null : resolved.repos().get(0);
    }

    /** An agent-launching node's label and the runtime capabilities it cannot run without. */
    public record NodeRuntimeRequirement(String label, Set<RuntimeCapability> required) {}

    /** One entry per node that launches an agent, by the same effective executor type the snapshot carries. */
    @Transactional(readOnly = true)
    public List<NodeRuntimeRequirement> agentNodeRequirements(UUID graphTemplateId) {
        List<NodeRuntimeRequirement> result = new ArrayList<>();
        for (TemplateNode tn : templateNodeRepo.findByGraphTemplateId(graphTemplateId)) {
            NodeDefinition nd = nodeDefRepo
                    .findById(tn.getNodeDefinitionId())
                    .orElseThrow(() -> new RuntimeException("NodeDefinition not found: " + tn.getNodeDefinitionId()));
            if (!ExecutorType.launchesAgent(effectiveExecutorType(nd, tn.getConfigOverrides()))) {
                continue;
            }
            Set<RuntimeCapability> required = EnumSet.noneOf(RuntimeCapability.class);
            if (wantsRepoSessions(tn.getConfigOverrides())) {
                required.add(RuntimeCapability.REPO_SESSIONS);
            }
            result.add(new NodeRuntimeRequirement(tn.getLabel(), required));
        }
        return result;
    }

    // Seeders write the string "true"; a JSON boolean is accepted too.
    private boolean wantsRepoSessions(String configOverridesJson) {
        if (configOverridesJson == null || configOverridesJson.isBlank()) return false;
        try {
            JsonNode flag = objectMapper.readTree(configOverridesJson).path("repo_sessions");
            return flag.isBoolean() ? flag.asBoolean() : "true".equalsIgnoreCase(flag.asText(""));
        } catch (Exception e) {
            return false;
        }
    }

    private Map<UUID, List<UUID>> dependenciesByRepo(UUID groupId) {
        Map<UUID, List<UUID>> byRepo = new HashMap<>();
        for (RepoGroupDependency edge : repoGroupDependencyRepo.findByRepoGroupId(groupId)) {
            byRepo.computeIfAbsent(edge.getGitRepoId(), k -> new ArrayList<>()).add(edge.getDependsOnGitRepoId());
        }
        return byRepo;
    }

    private record ResolvedRepos(List<GitRepo> repos, SoftwareProject project) {}

    private GitRepo resolveGitRepo(Map<String, Object> inputs) {
        if (inputs == null || !inputs.containsKey("git_repo_id")) {
            return null;
        }
        try {
            UUID gitRepoId = UUID.fromString(inputs.get("git_repo_id").toString());
            return gitRepoRepo.findById(gitRepoId).orElse(null);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private String deriveRepoName(String url) {
        return com.choruskube.core.util.RepoNameUtil.deriveRepoName(url);
    }

    // A missing key, not the string "null", is what tells the Worker to keep its own default.
    private static void putIfPresent(ObjectNode snapshot, String field, String value) {
        if (value != null && !value.isBlank()) {
            snapshot.put(field, value);
        }
    }

    /**
     * The executor type a node actually runs with, after its template's config overrides — the
     * same value {@link #buildSnapshot} writes into the node's {@code executor_type} field — so a
     * caller deciding whether a node runs an agent never drifts from what the orchestrator was told.
     */
    private String effectiveExecutorType(NodeDefinition nd, String configOverridesJson) {
        if (configOverridesJson != null && !configOverridesJson.isBlank()) {
            try {
                JsonNode overrides = objectMapper.readTree(configOverridesJson);
                JsonNode executorTypeOverride = overrides.path("executor_type");
                if (executorTypeOverride.isTextual()) {
                    return executorTypeOverride.asText();
                }
            } catch (Exception e) {
                // empty or invalid overrides — fall back to the definition's type below
            }
        }
        return nd.getExecutorType().name();
    }

    /**
     * Whether any node of this template launches an agent, by the rule {@link ExecutorType#launchesAgent}
     * applies to each node's {@code effectiveExecutorType} — lets a credential check scope itself to
     * agent runs without building the full snapshot.
     */
    @Transactional(readOnly = true)
    public boolean anyNodeLaunchesAgent(UUID graphTemplateId) {
        for (TemplateNode tn : templateNodeRepo.findByGraphTemplateId(graphTemplateId)) {
            NodeDefinition nd = nodeDefRepo
                    .findById(tn.getNodeDefinitionId())
                    .orElseThrow(() -> new RuntimeException("NodeDefinition not found: " + tn.getNodeDefinitionId()));
            if (ExecutorType.launchesAgent(effectiveExecutorType(nd, tn.getConfigOverrides()))) {
                return true;
            }
        }
        return false;
    }
}
