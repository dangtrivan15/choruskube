package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.model.Epic;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.enums.Priority;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

class TaskOrderingStrategyTest {

    private static final Instant T0 = Instant.parse("2026-01-01T00:00:00Z");

    @Test
    void higherEpicPriorityComesFirst() {
        Epic lowEpic = epic(Priority.low, null, T0);
        Epic highEpic = epic(Priority.high, null, T0.plusSeconds(1));
        Story fromLow = story(lowEpic, Priority.medium, null, T0);
        Story fromHigh = story(highEpic, Priority.medium, null, T0);

        assertThat(sort(List.of(fromLow, fromHigh), List.of(lowEpic, highEpic))).containsExactly(fromHigh, fromLow);
    }

    @Test
    void withinSameEpic_higherStoryPriorityComesFirst() {
        Epic e = epic(Priority.medium, null, T0);
        Story low = story(e, Priority.low, null, T0);
        Story high = story(e, Priority.high, null, T0.plusSeconds(1));

        assertThat(sort(List.of(low, high), List.of(e))).containsExactly(high, low);
    }

    @Test
    void equalPriorityEpics_doNotInterleave_theOlderEpicIsFinishedFirst() {
        // Stories created alternately across two equal Epics. Ranking by Story age alone would
        // alternate between them; the Epic has to be chosen before any Story key is consulted.
        Epic older = epic(Priority.high, null, T0);
        Epic newer = epic(Priority.high, null, T0.plusSeconds(10));
        Story newer1 = story(newer, Priority.medium, null, T0.plusSeconds(11));
        Story older1 = story(older, Priority.medium, null, T0.plusSeconds(12));
        Story newer2 = story(newer, Priority.medium, null, T0.plusSeconds(13));
        Story older2 = story(older, Priority.medium, null, T0.plusSeconds(14));

        assertThat(sort(List.of(newer1, older1, newer2, older2), List.of(older, newer)))
                .containsExactly(older1, older2, newer1, newer2);
    }

    @Test
    void aHigherPriorityStoryDoesNotPullAheadOfAnEarlierEpic() {
        Epic first = epic(Priority.high, null, T0);
        Epic second = epic(Priority.high, null, T0.plusSeconds(1));
        Story fromFirst = story(first, Priority.low, null, T0.plusSeconds(5));
        Story fromSecond = story(second, Priority.high, LocalDate.of(2026, 1, 2), T0);

        assertThat(sort(List.of(fromSecond, fromFirst), List.of(first, second))).containsExactly(fromFirst, fromSecond);
    }

    @Test
    void amongEqualPriorityEpics_aStartedEpicComesBeforeAnOlderUnstartedOne() {
        Epic olderUntouched = epic(Priority.high, null, T0);
        Epic newerStarted = epic(Priority.high, null, T0.plusSeconds(10));
        Story fromUntouched = story(olderUntouched, Priority.medium, null, T0);
        Story fromStarted = story(newerStarted, Priority.medium, null, T0.plusSeconds(10));

        assertThat(sort(
                        List.of(fromUntouched, fromStarted),
                        List.of(olderUntouched, newerStarted),
                        Set.of(newerStarted.getId())))
                .containsExactly(fromStarted, fromUntouched);
    }

    @Test
    void withinAnEpic_aStartedStoryComesBeforeAnOlderUnstartedOne() {
        Epic e = epic(Priority.medium, null, T0);
        Story olderUntouched = story(e, Priority.medium, null, T0);
        Story newerStarted = story(e, Priority.medium, null, T0.plusSeconds(10));

        assertThat(sort(List.of(olderUntouched, newerStarted), List.of(e), Set.of(e.getId(), newerStarted.getId())))
                .containsExactly(newerStarted, olderUntouched);
    }

    @Test
    void anEarlierTargetDateOutranksBeingStarted() {
        // A date is the user's explicit signal; being started is only inferred from progress.
        Epic startedUndated = epic(Priority.high, null, T0);
        Epic untouchedDated = epic(Priority.high, LocalDate.of(2026, 3, 1), T0.plusSeconds(10));
        Story fromStarted = story(startedUndated, Priority.medium, null, T0);
        Story fromDated = story(untouchedDated, Priority.medium, null, T0.plusSeconds(10));

        assertThat(sort(
                        List.of(fromStarted, fromDated),
                        List.of(startedUndated, untouchedDated),
                        Set.of(startedUndated.getId(), fromStarted.getId())))
                .containsExactly(fromDated, fromStarted);
    }

    @Test
    void earlierTargetDateWins_andNullSortsLast() {
        Epic soon = epic(Priority.medium, LocalDate.of(2026, 1, 1), T0.plusSeconds(2));
        Epic later = epic(Priority.medium, LocalDate.of(2027, 1, 1), T0.plusSeconds(1));
        Epic undated = epic(Priority.medium, null, T0);
        Story s1 = story(soon, Priority.medium, null, T0);
        Story s2 = story(later, Priority.medium, null, T0);
        Story s3 = story(undated, Priority.medium, null, T0);

        assertThat(sort(List.of(s3, s2, s1), List.of(soon, later, undated))).containsExactly(s1, s2, s3);
    }

    @Test
    void tiedOnEveryPriorKey_storyIdBreaksTheTieDeterministically() {
        Epic e = epic(Priority.medium, null, T0);
        Story smallerId = story(e, Priority.medium, null, T0);
        smallerId.setId(UUID.fromString("00000000-0000-0000-0000-000000000001"));
        Story largerId = story(e, Priority.medium, null, T0);
        largerId.setId(UUID.fromString("00000000-0000-0000-0000-000000000002"));

        assertThat(sort(List.of(largerId, smallerId), List.of(e))).containsExactly(smallerId, largerId);
    }

    @Test
    void tiedEpicsWithNoCreationTime_epicIdKeepsTheirStoriesGrouped() {
        Epic a = epic(Priority.medium, null, null);
        a.setId(UUID.fromString("00000000-0000-0000-0000-00000000000a"));
        Epic b = epic(Priority.medium, null, null);
        b.setId(UUID.fromString("00000000-0000-0000-0000-00000000000b"));
        Story b1 = story(b, Priority.medium, null, T0);
        Story a1 = story(a, Priority.medium, null, T0.plusSeconds(1));
        Story b2 = story(b, Priority.medium, null, T0.plusSeconds(2));

        assertThat(sort(List.of(b1, a1, b2), List.of(a, b))).containsExactly(a1, b1, b2);
    }

    private static List<Story> sort(List<Story> stories, List<Epic> epics) {
        return sort(stories, epics, Set.of());
    }

    private static List<Story> sort(List<Story> stories, List<Epic> epics, Set<UUID> startedIds) {
        Map<UUID, Epic> epicsById = epics.stream().collect(Collectors.toMap(Epic::getId, e -> e));
        return stories.stream()
                .<AutopilotFrontierItem>map(AutopilotFrontierItem.StoryRunItem::new)
                .sorted(TaskOrderingStrategy.itemComparator(epicsById, startedIds))
                .map(item -> ((AutopilotFrontierItem.StoryRunItem) item).story())
                .toList();
    }

    // Fixture builders — set ids explicitly since nothing is persisted here.
    private static Epic epic(Priority p, LocalDate target, Instant createdAt) {
        Epic e = new Epic();
        e.setId(UUID.randomUUID());
        e.setPriority(p);
        e.setTargetDate(target);
        ReflectionTestUtils.setField(e, "createdAt", createdAt);
        return e;
    }

    private static Story story(Epic parent, Priority p, LocalDate target, Instant createdAt) {
        Story s = new Story();
        s.setId(UUID.randomUUID());
        s.setEpicId(parent.getId());
        s.setPriority(p);
        s.setTargetDate(target);
        ReflectionTestUtils.setField(s, "createdAt", createdAt);
        return s;
    }
}
