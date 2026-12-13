package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkItemDependency;
import com.choruskube.core.model.enums.BlockableItemType;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class StoryBlockersTest {

    private final UUID epic = UUID.randomUUID();
    private final Story theStory = story(epic);
    private final Story otherStory = story(epic);
    private final Task setTask = task(theStory);
    private final Task sibling = task(theStory);
    private final Task otherTask = task(otherStory);

    private static Story story(UUID epicId) {
        Story s = new Story();
        s.setId(UUID.randomUUID());
        s.setEpicId(epicId);
        return s;
    }

    private static Task task(Story story) {
        Task t = new Task();
        t.setId(UUID.randomUUID());
        t.setStoryId(story.getId());
        return t;
    }

    private static WorkItemDependency edge(
            BlockableItemType blockingType, UUID blocking, BlockableItemType blockedType, UUID blocked) {
        WorkItemDependency d = new WorkItemDependency();
        d.setBlockingItemType(blockingType);
        d.setBlockingItemId(blocking);
        d.setBlockedItemType(blockedType);
        d.setBlockedItemId(blocked);
        return d;
    }

    private List<StoryBlockers.OutsideBlocker> of(WorkItemDependency edge, Map<UUID, String> status) {
        EpicReadinessAssembler.EpicCandidates c = new EpicReadinessAssembler.EpicCandidates(
                List.of(theStory, otherStory),
                Map.of(theStory.getId(), List.of(setTask, sibling), otherStory.getId(), List.of(otherTask)),
                Set.of(),
                Map.of(),
                Map.of());
        EpicReadinessAssembler.Assembly a = new EpicReadinessAssembler.Assembly(
                Map.of(), List.of(), List.of(), List.of(edge), Map.of(), new HashMap<>(status));
        return StoryBlockers.of(theStory, Set.of(setTask.getId()), c, a);
    }

    @Test
    void aTaskOfAnotherStoryBlockingASetTask_isOutside() {
        assertThat(of(
                        edge(BlockableItemType.task, otherTask.getId(), BlockableItemType.task, setTask.getId()),
                        Map.of(otherTask.getId(), "in_progress")))
                .containsExactly(
                        new StoryBlockers.OutsideBlocker(setTask.getId(), BlockableItemType.task, otherTask.getId()));
    }

    @Test
    void aDoneOrRolledOutBlocker_isNot() {
        var e = edge(BlockableItemType.task, otherTask.getId(), BlockableItemType.task, setTask.getId());
        assertThat(of(e, Map.of(otherTask.getId(), "done"))).isEmpty();
        assertThat(of(e, Map.of(otherTask.getId(), "rolled_out"))).isEmpty();
    }

    @Test
    void aSiblingTaskOfTheSameStory_isNot() {
        assertThat(of(
                        edge(BlockableItemType.task, sibling.getId(), BlockableItemType.task, setTask.getId()),
                        Map.of(sibling.getId(), "backlog")))
                .isEmpty();
    }

    @Test
    void storyLevelAndEpicLevelBlockersCount() {
        assertThat(of(
                        edge(BlockableItemType.story, otherStory.getId(), BlockableItemType.story, theStory.getId()),
                        Map.of(otherStory.getId(), "in_progress")))
                .singleElement()
                .satisfies(b -> assertThat(b.blockedTaskId()).isNull());
        assertThat(of(
                        edge(BlockableItemType.task, otherTask.getId(), BlockableItemType.epic, epic),
                        Map.of(otherTask.getId(), "backlog")))
                .hasSize(1);
    }
}
