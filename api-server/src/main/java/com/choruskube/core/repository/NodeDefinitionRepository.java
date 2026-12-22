package com.choruskube.core.repository;

import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.enums.ExecutorType;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;

public interface NodeDefinitionRepository
        extends JpaRepository<NodeDefinition, UUID>, JpaSpecificationExecutor<NodeDefinition> {

    Optional<NodeDefinition> findFirstByNameAndExecutorTypeOrderByIdAsc(String name, ExecutorType executorType);
}
