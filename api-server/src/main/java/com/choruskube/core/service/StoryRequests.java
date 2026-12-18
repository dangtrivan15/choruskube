package com.choruskube.core.service;

import com.choruskube.core.model.Epic;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import java.util.List;

/** The {@code story_request} run input every run started from a Story carries. */
final class StoryRequests {

    private StoryRequests() {}

    /**
     * The Story leads, so the agent cannot mistake the Epic's background for the unit of work. Each
     * existing item carries its app link: the prompts take every id from a link's last segment.
     */
    static String compose(Story story, Epic epic, List<Task> tasksOldestFirst) {
        String epicPath = "/roadmap/epics/" + epic.getId();
        StringBuilder sb = new StringBuilder();
        sb.append("## ").append(story.getTitle());
        sb.append("\n\nLink: [")
                .append(story.getTitle())
                .append("](")
                .append(epicPath)
                .append("/stories/")
                .append(story.getId())
                .append(")");
        appendParagraph(sb, story.getDescription());

        sb.append("\n\n## Parent context");
        sb.append("\n\n### Epic: ").append(epic.getTitle());
        sb.append("\n\nLink: [")
                .append(epic.getTitle())
                .append("](")
                .append(epicPath)
                .append(")");
        appendParagraph(sb, epic.getDescription());
        if (isNotBlank(epic.getMotivation())) {
            sb.append("\n\nMotivation: ").append(epic.getMotivation());
        }

        sb.append("\n\n## Existing Tasks");
        if (tasksOldestFirst.isEmpty()) {
            sb.append("\n\nNone yet.");
        } else {
            sb.append("\n");
            for (Task task : tasksOldestFirst) {
                sb.append("\n- [")
                        .append(task.getTitle())
                        .append("](/tasks/")
                        .append(task.getId())
                        .append(") — status: ")
                        .append(task.getStatus().name());
                if (isNotBlank(task.getDescription())) {
                    sb.append("\n  ").append(task.getDescription().strip().replace("\n", "\n  "));
                }
            }
        }
        return sb.toString();
    }

    static void appendParagraph(StringBuilder sb, String text) {
        if (isNotBlank(text)) {
            sb.append("\n\n").append(text.strip());
        }
    }

    static boolean isNotBlank(String s) {
        return s != null && !s.isBlank();
    }
}
