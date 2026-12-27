package com.choruskube.core.specification;

import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.enums.BoardLane;
import com.choruskube.core.model.enums.WorkItemStatus;
import jakarta.persistence.criteria.AbstractQuery;
import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.CriteriaQuery;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import jakarta.persistence.criteria.Subquery;
import java.util.UUID;
import org.springframework.data.jpa.domain.Specification;

/**
 * Filters Epics or Stories to one board column. An item is in {@code done} when it has at least
 * one Task, no Task of it has a status other than {@code done}, and its stage is not
 * {@code rolled_out}. That is {@code RollupCalculator}'s {@code doneTasks == totalTasks} over the
 * same Task rows, so the two must change together.
 */
public final class BoardLaneSpecifications {

    private BoardLaneSpecifications() {}

    /** Adds to {@code tasks} the condition that it belongs to {@code item}. */
    @FunctionalInterface
    public interface TaskOwnership<T> {
        Predicate owns(Root<T> item, Root<Task> task, AbstractQuery<?> parent, CriteriaBuilder cb);
    }

    /** A Story's own Tasks. */
    public static final TaskOwnership<Story> STORY_TASKS =
            (story, task, parent, cb) -> cb.equal(task.get("storyId"), story.get("id"));

    /** All Tasks across an Epic's Stories. */
    public static <T> TaskOwnership<T> epicTasks() {
        return (epic, task, parent, cb) -> {
            Subquery<UUID> stories = parent.subquery(UUID.class);
            Root<Story> story = stories.from(Story.class);
            stories.select(story.get("id")).where(cb.equal(story.get("epicId"), epic.get("id")));
            return task.get("storyId").in(stories);
        };
    }

    public static <T> Specification<T> inLane(BoardLane lane, TaskOwnership<T> ownership) {
        return (root, query, cb) -> {
            Expression<WorkItemStatus> stage = root.get("stage");
            Predicate notRolledOut = cb.notEqual(stage, WorkItemStatus.rolled_out);
            Predicate done = cb.and(
                    notRolledOut,
                    cb.exists(tasks(root, query, cb, ownership, false)),
                    cb.not(cb.exists(tasks(root, query, cb, ownership, true))));
            return switch (lane) {
                case done -> done;
                case rolled_out -> cb.equal(stage, WorkItemStatus.rolled_out);
                case backlog -> cb.and(cb.equal(stage, WorkItemStatus.backlog), cb.not(done));
                case in_progress -> cb.and(cb.equal(stage, WorkItemStatus.in_progress), cb.not(done));
            };
        };
    }

    private static <T> Subquery<Integer> tasks(
            Root<T> root,
            CriteriaQuery<?> query,
            CriteriaBuilder cb,
            TaskOwnership<T> ownership,
            boolean unfinishedOnly) {
        Subquery<Integer> sub = query.subquery(Integer.class);
        Root<Task> task = sub.from(Task.class);
        Predicate where = ownership.owns(root, task, sub, cb);
        if (unfinishedOnly) {
            where = cb.and(where, cb.notEqual(task.get("status"), WorkItemStatus.done));
        }
        return sub.select(cb.literal(1)).where(where);
    }
}
