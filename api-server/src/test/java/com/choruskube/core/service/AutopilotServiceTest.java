package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.dto.AutopilotStatusResponse;
import com.choruskube.core.dto.AutopilotTaskRef;
import com.choruskube.core.event.MappableCreated;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.QuotaExceededException;
import com.choruskube.core.model.Autopilot;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkItemDependency;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.BlockableItemType;
import com.choruskube.core.model.enums.Priority;
import com.choruskube.core.model.enums.Readiness;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.AutopilotRepository;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.RunPullRequestRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * The tick's decision-making, isolated from the database. The arithmetic this pins — slot
 * accounting, the failure breaker, settle idempotence, ordering — is where the Autopilot decides
 * to spend money on agent containers, and every branch of it is reachable with mocks. The
 * end-to-end path against real Postgres, real readiness and a real start is pinned separately by
 * {@code AutopilotServiceIntegrationTest}.
 *
 * <p>The repository mocks <strong>emulate the row</strong> rather than record calls: each
 * {@code @Modifying} statement's answer applies that statement's effect to the fixture, so the
 * behavioural assertions below read the same way they did when the tick wrote the row through an
 * entity. That is deliberate — the restructure changed the mechanism, not the arithmetic, and a
 * test suite that had to be rewritten to accommodate it would have hidden exactly that.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AutopilotServiceTest {

    @Mock
    private AutopilotRepository autopilotRepo;

    @Mock
    private WorkflowRunRepository runRepo;

    @Mock
    private EpicRepository epicRepo;

    @Mock
    private StoryRepository storyRepo;

    @Mock
    private TaskRepository taskRepo;

    /**
     * Only reached by {@code whyIdle}, which asks how many of this Autopilot's registered pull
     * requests can never be resolved. Lenient settings leave the unstubbed answer at 0, which is
     * the "nothing wrong" case every pre-existing assertion here was written against.
     */
    @Mock
    private RunPullRequestRepository prRepo;

    @Mock
    private EpicReadinessAssembler readinessAssembler;

    @Mock
    private AutopilotCandidateSource candidateSource;

    @Mock
    private AutopilotSlotCounter slotCounter;

    @Mock
    private TaskService taskService;

    @Mock
    private StoryDesignService storyDesignService;

    @Mock
    private StorySpecService specService;

    @Mock
    private RunEventPublisher eventPublisher;

    @Mock
    private PlatformTransactionManager transactionManager;

    private static final String THIS_INSTANCE = "instance-under-test";
    private static final String ANOTHER_INSTANCE = "the-other-replica";

    private final UUID autopilotId = UUID.randomUUID();

    /** The lease columns, emulated so the tests exercise the real acquire/renew/release conditions. */
    private String leaseOwner;

    private Instant leaseUntil;

    private Autopilot autopilot;

    /** Everything the service published as a Spring application event — the ownership event. */
    private final List<Object> ownershipEvents = new ArrayList<>();

    private final List<EpicFixture> epics = new ArrayList<>();
    private final List<WorkflowRun> live = new ArrayList<>();

    /**
     * Runs in the Autopilot's scope that it did not start — a person's manual runs. Invisible to
     * {@code findByAutopilotIdAndStatusIn} (their {@code autopilot_id} is null), but the {@link
     * AutopilotSlotCounter} counts them toward occupancy, which is the whole point of the seam.
     * Empty by default, so scope-wide occupancy equals {@code live} and every pre-existing slot
     * assertion is untouched.
     */
    private final List<WorkflowRun> manualLive = new ArrayList<>();

    private final List<WorkflowRun> settleBatch = new ArrayList<>();
    private final Map<UUID, Readiness> readiness = new HashMap<>();
    private final Map<UUID, String> notDesignedReasons = new HashMap<>();

    /**
     * Each Story's approved spec version. {@link #story} approves by default: a Task starts only
     * under a designed Story, so every Task-centred case below needs one to mean what it says.
     */
    private final Map<UUID, Integer> specVersions = new HashMap<>();

    private final Set<UUID> openDesignRuns = new HashSet<>();

    /** Every Story Design run, live or finished, soft-deleted included — what the newest-run read sees. */
    private final List<WorkflowRun> designRunHistory = new ArrayList<>();

    private final List<WorkItemDependency> edges = new ArrayList<>();
    private final Map<UUID, Task> tasksById = new LinkedHashMap<>();
    private final Map<UUID, Story> storiesById = new LinkedHashMap<>();

    @BeforeEach
    void setUp() {
        autopilot = new Autopilot();
        autopilot.setId(autopilotId);
        autopilot.setCreatedAt(Instant.now());
        autopilot.setEngaged(true);
        leaseOwner = null;
        leaseUntil = null;
    }

    // -----------------------------------------------------------------------------------
    // 1 — engagement
    // -----------------------------------------------------------------------------------

    @Test
    void tick_whenDisengaged_doesNothing() {
        autopilot.setEngaged(false);
        Task ready = task(story(epic("E")), "Ready", WorkItemStatus.backlog, Readiness.READY);

        newService().tick();

        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
        verify(taskService, never()).startForAutopilot(any(), any());
        assertThat(ready.getStatus()).isEqualTo(WorkItemStatus.backlog);
    }

    @Test
    void tick_whenNoRowExists_doesNothingAndInsertsNothing() {
        autopilot = null;

        newService().tick();

        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
        verify(autopilotRepo, never()).insertDefaults(any());
    }

    @Test
    void tickCurrentScope_whenDisengaged_startsReadyWorkAnyway() {
        // The manual tick is an explicit human action, so it runs a full pass whatever the engaged
        // flag says — the flag gates only the unattended scheduler. Without this a disengaged
        // Autopilot's "Run tick now" button is a no-op that still returns 200.
        autopilot.setEngaged(false);
        Task ready = task(story(epic("E")), "Ready", WorkItemStatus.backlog, Readiness.READY);

        newService().tickCurrentScope();

        verify(autopilotRepo).acquireTickLease(eq(autopilotId), eq(THIS_INSTANCE), anyInt());
        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
    }

    @Test
    void tickCurrentScope_resolvesTheCallersAutopilot_notEveryEngagedRow() {
        // Org-scoped: a manual tick acts on the caller's own Autopilot (forCurrentScope), never the
        // scheduler's installation-wide findAllEngaged sweep — that sweep from a per-org request
        // would tick other organisations' Autopilots the caller has no authority over.
        RecordingResolver resolver = engaged(autopilotId);

        newService(Duration.ofMinutes(5), resolver).tickCurrentScope();

        assertThat(resolver.requestScopedCalls).isEqualTo(1);
        assertThat(resolver.engagedLookups)
                .as("the manual tick must not use the global sweep")
                .isZero();
    }

    // -----------------------------------------------------------------------------------
    // 2 — slots
    // -----------------------------------------------------------------------------------

    @Test
    void tick_withOneSlotAndTwoReadyTasks_startsExactlyOne() {
        // The two Tasks sit in Epics of different priority so the comparator, not UUID order,
        // decides which one a single slot buys.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);

        newService().tick();

        verify(taskService).startForAutopilot(first.getId(), autopilotId);
        verify(taskService, times(1)).startForAutopilot(any(), any());
    }

    @Test
    void tick_whenSlotsFull_startsNothing() {
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        run(WorkflowRunStatus.running, null);

        newService().tick();

        verify(taskService, never()).startForAutopilot(any(), any());
    }

    @Test
    void tick_manuallyStartedRunOccupiesASlot_soAutopilotStartsNothing() {
        // A person restarting a run from the task page launches a real agent pod with a null
        // autopilot_id. findByAutopilotIdAndStatusIn never sees it, but max_parallel still has to,
        // or max_parallel = 1 with one manual run in flight oversubscribes the cluster.
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        manualRun(WorkflowRunStatus.running);

        newService().tick();

        verify(taskService, never()).startForAutopilot(any(), any());
    }

    @Test
    void status_manuallyStartedRunsCountTowardInFlightAndSlots() {
        // The panel's "N of M in use / K available" must reflect the same scope-wide occupancy the
        // tick gates on — otherwise it reports a free slot the Autopilot will refuse to fill.
        manualRun(WorkflowRunStatus.running);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.inFlight()).as("the manual run occupies a slot").isEqualTo(1);
        assertThat(status.slots()).as("no slot is free at max_parallel = 1").isZero();
        assertThat(status.whyIdle()).contains("At capacity — 1 of 1 slot(s) in use");
    }

    @Test
    void tick_parkedRunDoesNotOccupyASlot_soWorkStillStarts() {
        // A run parked on a human dispatches no workload, so holding its slot would
        // idle the Autopilot for exactly as long as the user is away — the original problem.
        StoryFixture s = story(epic("E"));
        Task ready = task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        run(WorkflowRunStatus.awaiting_human, null);

        newService().tick();

        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
    }

    @Test
    void tick_awaitingRetryDoesNotOccupyASlot() {
        StoryFixture s = story(epic("E"));
        Task ready = task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        WorkflowRun dead = run(WorkflowRunStatus.awaiting_retry, null);
        dead.setAutopilotSettledAt(Instant.now());

        newService().tick();

        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
    }

    @Test
    void tick_blockedTaskIsNotOnTheFrontier() {
        StoryFixture s = story(epic("E"));
        task(s, "Blocked", WorkItemStatus.backlog, Readiness.BLOCKED);
        task(s, "AlreadyStarted", WorkItemStatus.in_progress, Readiness.READY);

        newService().tick();

        verify(taskService, never()).startForAutopilot(any(), any());
    }

    @Test
    void tick_ceilingLoweredMidPass_isObeyedForTheRestOfThePass() {
        // max_parallel is a live setting, not a figure the pass gets to bank at the start. Someone
        // watching costs climb and dropping the ceiling to 1 must not be told to wait out a pass
        // that already decided it could afford two.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task second = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenAnswer(invocation -> {
            run(WorkflowRunStatus.running, null);
            autopilot.setMaxParallel(1);
            return null;
        });

        newService().tick();

        verify(taskService).startForAutopilot(first.getId(), autopilotId);
        verify(taskService, never()).startForAutopilot(eq(second.getId()), any());
    }

    @Test
    void tick_slotTakenByAnotherReplicaMidPass_stopsStarting() {
        // The planning phase counted slots before anything started, and it runs in no transaction
        // of its own — so by the second start another replica's pods may already fill the ceiling.
        // Cheaper to ask again than to hand out capacity that no longer exists.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task second = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenAnswer(invocation -> {
            run(WorkflowRunStatus.running, null);
            run(WorkflowRunStatus.running, null);
            return null;
        });

        newService().tick();

        verify(taskService).startForAutopilot(first.getId(), autopilotId);
        verify(taskService, never()).startForAutopilot(eq(second.getId()), any());
    }

    // -----------------------------------------------------------------------------------
    // 3 — the failure breaker
    // -----------------------------------------------------------------------------------

    @Test
    void tick_quotaExceeded_endsTickWithoutIncrementingFailures() {
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task second = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any()))
                .thenThrow(new QuotaExceededException("Run quota reached"));

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isZero();
        assertThat(autopilot.isEngaged()).isTrue();
        // Back-pressure ends the whole tick: the next Task would hit the same quota.
        verify(taskService, never()).startForAutopilot(eq(second.getId()), any());
        verify(taskService, times(1)).startForAutopilot(any(), any());
    }

    @Test
    void tick_startThrows_incrementsFailures() {
        StoryFixture s = story(epic("E"));
        Task first = task(s, "First", WorkItemStatus.backlog, Readiness.READY);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenThrow(new IllegalStateException("boom"));

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
        assertThat(autopilot.isEngaged()).isTrue();
    }

    @Test
    void tick_startThrows_addsToTheCounterRatherThanSettingIt() {
        // The statement is `consecutive_failures = consecutive_failures + 1`, so the caller never
        // supplies the old value and cannot overwrite a concurrent replica's contribution. Pinned
        // here at the call, and against real Postgres by AutopilotServiceIntegrationTest.
        StoryFixture s = story(epic("E"));
        Task first = task(s, "First", WorkItemStatus.backlog, Readiness.READY);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenThrow(new IllegalStateException("boom"));

        newService().tick();

        verify(autopilotRepo).addFailures(eq(autopilotId), eq(1), any());
    }

    @Test
    void tick_thirdConsecutiveFailure_disengagesWithReason() {
        StoryFixture s = story(epic("E"));
        Task first = task(s, "First", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setConsecutiveFailures(2);
        when(taskService.startForAutopilot(eq(first.getId()), any()))
                .thenThrow(new IllegalStateException("agent image is broken"));

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(3);
        assertThat(autopilot.isEngaged()).isFalse();
        assertThat(autopilot.getDisengagedReason())
                .contains("3 consecutive failures")
                .contains("agent image is broken");
    }

    @Test
    void tick_completedRun_resetsFailures() {
        autopilot.setConsecutiveFailures(2);
        settling(WorkflowRunStatus.completed);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isZero();
        assertThat(autopilot.isEngaged()).isTrue();
    }

    @Test
    void tick_failedRun_incrementsFailures() {
        settling(WorkflowRunStatus.failed);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
    }

    @Test
    void tick_awaitingRetryRun_countsAsAFailure() {
        settling(WorkflowRunStatus.awaiting_retry);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
    }

    @Test
    void tick_cancelledRun_settlesWithoutTouchingTheCounter() {
        // A human cancelling is not the Autopilot failing — and it must not leave stale failure
        // credit behind either, so the run settles with no effect in either direction.
        autopilot.setConsecutiveFailures(1);
        WorkflowRun cancelled = settling(WorkflowRunStatus.cancelled);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
        assertThat(cancelled.getAutopilotSettledAt()).isNotNull();
        verify(autopilotRepo, never()).addFailures(any(), anyInt(), any());
        verify(autopilotRepo, never()).resetFailures(any(), any());
    }

    @Test
    void tick_blockedRun_settlesWithoutTouchingTheCounter() {
        autopilot.setConsecutiveFailures(1);
        WorkflowRun blocked = settling(WorkflowRunStatus.blocked);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
        assertThat(blocked.getAutopilotSettledAt()).isNotNull();
        verify(autopilotRepo, never()).addFailures(any(), anyInt(), any());
        verify(autopilotRepo, never()).resetFailures(any(), any());
    }

    @Test
    void tick_mixedSettleBatch_anyFailureWins() {
        // Otherwise the outcome depends on the order the query happened to return rows in.
        autopilot.setConsecutiveFailures(1);
        settling(WorkflowRunStatus.completed);
        settling(WorkflowRunStatus.failed);

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(2);
    }

    @Test
    void tick_settle_stampsEveryRunSoTheNextTickCannotCountItAgain() {
        // awaiting_retry is a durable STATUS, not an event: under a last_tick_at time window, any
        // unrelated re-save of this run would re-enter the window and be counted afresh, and three
        // touches of one dead run would disengage the Autopilot on their own.
        WorkflowRun dead = settling(WorkflowRunStatus.awaiting_retry);

        AutopilotService service = newService();
        service.tick();
        assertThat(dead.getAutopilotSettledAt()).isNotNull();
        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);

        // The settle query is keyed on the marker, so a stamped run is simply not in the batch.
        settleBatch.clear();
        service.tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
        assertThat(autopilot.isEngaged()).isTrue();
    }

    @Test
    void tick_breakerTrips_stopsBeforeStartingAnything() {
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setConsecutiveFailures(2);
        settling(WorkflowRunStatus.failed);

        newService().tick();

        assertThat(autopilot.isEngaged()).isFalse();
        assertThat(autopilot.getDisengagedReason()).isNotNull();
        verify(taskService, never()).startForAutopilot(any(), any());
    }

    @Test
    void tickCurrentScope_whenAFailureWouldTripTheBreaker_startsAnyway() {
        // Option A: a manual pass still counts the failure and lets the breaker disengage the
        // Autopilot for future automatic operation, but the breaker never aborts the pass the human
        // just asked for. The scheduler equivalent (tick_breakerTrips_stopsBeforeStartingAnything)
        // starts nothing here; the human clicking once is its own throttle.
        Task ready = task(story(epic("E")), "Ready", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setConsecutiveFailures(2);
        settling(WorkflowRunStatus.failed);

        newService().tickCurrentScope();

        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
        assertThat(autopilot.getDisengagedReason())
                .as("the failure is still recorded")
                .isNotNull();
    }

    // -----------------------------------------------------------------------------------
    // 4 — the tick lease and the phase boundaries
    // -----------------------------------------------------------------------------------

    @Test
    void tick_claimsTheLeaseAndNeverTakesARowLockOnTheAutopilotRow() {
        // The lease replaced pg_advisory_xact_lock because that lock is TRANSACTION-scoped: once
        // the tick became four short transactions it was released when phase 1 committed, leaving
        // planning and starting open to a second instance counting the same free slots.
        //
        // What must never change is the shape. A start inserts a run whose foreign key takes FOR
        // KEY SHARE on autopilot(id). That is compatible with the FOR NO KEY UPDATE a plain UPDATE
        // takes — including every lease statement — but NOT with FOR UPDATE, and because the tick
        // would not itself be waiting on anything, Postgres would see no cycle and never fire
        // deadlock detection. Every start would block to statement timeout: a hang, not an error.
        story(epic("E"));

        newService().tick();

        verify(autopilotRepo).acquireTickLease(eq(autopilotId), eq(THIS_INSTANCE), anyInt());
        assertThat(Arrays.stream(AutopilotRepository.class.getMethods())
                        .filter(m -> m.isAnnotationPresent(Lock.class))
                        .map(Method::getName))
                .as("a locking finder on the autopilot row is the other way to cause the same hang")
                .isEmpty();
    }

    @Test
    void mutatorsNeverTouchTheLease() {
        // Every mutation is a single statement now, so there is nothing to serialise them against
        // and nothing for them to wait out. This is what retired the lock_timeout and the 409 that
        // used to tell an HTTP caller its change had lost a race with an in-flight tick — an
        // emergency stop must not be refused because a pass happens to be running.
        AutopilotService service = newService();

        service.engage();
        service.update(2, null);
        service.disengage();

        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
        verify(autopilotRepo, never()).renewTickLease(any(), any(), anyInt());
    }

    @Test
    void tick_claimsTheLeaseFirst_rereadsTheRowBeforePublishing_andReleasesLast() {
        // The whole pass, in the only order that makes the phases worth splitting: the lease is
        // claimed before any phase and given back after all of them, and the published payload is
        // built from a read that happens AFTER the starts rather than from the row the pass began
        // with.
        story(epic("E"));
        InOrder inOrder = inOrder(autopilotRepo, eventPublisher);

        newService().tick();

        inOrder.verify(autopilotRepo).acquireTickLease(eq(autopilotId), eq(THIS_INSTANCE), anyInt());
        inOrder.verify(autopilotRepo).stampTick(eq(autopilotId), any());
        inOrder.verify(autopilotRepo).findById(autopilotId);
        inOrder.verify(eventPublisher).publishAutopilotChanged(any(), any());
        inOrder.verify(autopilotRepo).releaseTickLease(eq(autopilotId), eq(THIS_INSTANCE));
    }

    @Test
    void tick_whenAnotherInstanceHoldsTheLease_returnsImmediatelyAndDoesNothing() {
        // Skipped, not queued. Waiting would pile instances up behind one slow pass; skipping
        // costs a scheduler interval and the work is still there next time.
        story(epic("E"));
        task(story(epic("Work")), "Ready", WorkItemStatus.backlog, Readiness.READY);
        leaseOwner = ANOTHER_INSTANCE;
        leaseUntil = Instant.now().plus(Duration.ofMinutes(5));

        newService().tick();

        verify(autopilotRepo, never()).stampTick(any(), any());
        verify(taskService, never()).startForAutopilot(any(), any());
        verify(eventPublisher, never()).publishAutopilotChanged(any(), any());
        verify(autopilotRepo, never()).releaseTickLease(any(), eq(ANOTHER_INSTANCE));
    }

    @Test
    void tick_whenAnotherInstancesLeaseHasExpired_reclaimsIt() {
        // Self-healing is the reason this is a lease and not a session-scoped lock: an instance
        // that died mid-pass must not wedge the Autopilot until someone restarts something.
        Task ready = task(story(epic("E")), "Ready", WorkItemStatus.backlog, Readiness.READY);
        leaseOwner = ANOTHER_INSTANCE;
        leaseUntil = Instant.now().minus(Duration.ofMinutes(1));

        newService().tick();

        assertThat(leaseOwner).isNull();
        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
    }

    @Test
    void tick_leaseLostMidPass_stopsStartingAndCountsNoFailure() {
        // Overrunning the TTL means another instance is now the one allowed to do this work.
        // Abandoning the pass is the correct response, and it is emphatically not a failure —
        // counting it would let three slow passes disengage the Autopilot.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task second = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenAnswer(invocation -> {
            leaseOwner = ANOTHER_INSTANCE;
            return null;
        });

        newService().tick();

        verify(taskService, never()).startForAutopilot(eq(second.getId()), any());
        assertThat(autopilot.getConsecutiveFailures()).isZero();
        assertThat(autopilot.isEngaged()).isTrue();
        // The instance that took the lease over owns the reporting too — two writers on one live
        // panel would fight, and its view is the current one.
        verify(eventPublisher, never()).publishAutopilotChanged(any(), any());
    }

    @Test
    void tick_releasesTheLeaseEvenWhenAPhaseThrows() {
        // A pass that dies without releasing costs a whole TTL of idleness. Cheap to prevent.
        story(epic("E"));
        // Stubbed after the service is built: newService() re-stubs this mock, and re-stubbing a
        // thenThrow would make the harness itself throw.
        AutopilotService service = newService();
        when(runRepo.findByAutopilotIdAndAutopilotSettledAtIsNullAndStatusIn(any(), any()))
                .thenThrow(new IllegalStateException("database went away"));

        assertThatThrownBy(service::tick).isInstanceOf(IllegalStateException.class);

        verify(autopilotRepo).releaseTickLease(eq(autopilotId), eq(THIS_INSTANCE));
    }

    @Test
    void tick_disengagedBetweenTheFirstReadAndTheLease_stopsWithoutStampingOrPublishing() {
        // The read in tick() precedes the lease, so it can already be stale by the time the pass
        // actually begins.
        story(epic("E"));
        // Stubbed after the service is built, so newService()'s own stubbing does not undo it.
        AutopilotService service = newService();
        when(autopilotRepo.findEngagedById(any())).thenReturn(Optional.of(false));

        service.tick();

        verify(autopilotRepo, never()).stampTick(any(), any());
        verify(taskService, never()).startForAutopilot(any(), any());
        verify(eventPublisher, never()).publishAutopilotChanged(any(), any());
        verify(autopilotRepo).releaseTickLease(eq(autopilotId), eq(THIS_INSTANCE));
    }

    @Test
    void tick_startRejectedAsAConflict_isNotAFailureAndThePassContinues() {
        // A ConflictException out of startForAutopilot always means the same thing: this Task is
        // no longer the backlog, READY Task the frontier was swept for — a human clicked Start, a
        // dependency appeared, or an instance that overran its lease got here first. The roadmap
        // moved under a plan; the platform is fine. Counting it would disengage the Autopilot
        // after three lost races.
        Task contended = task(story(epic("High", Priority.high)), "Contended", WorkItemStatus.backlog, Readiness.READY);
        Task next = task(story(epic("Low", Priority.low)), "Next", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        autopilot.setConsecutiveFailures(2);
        when(taskService.startForAutopilot(eq(contended.getId()), any()))
                .thenThrow(new ConflictException("Can only start tasks in backlog status"));

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures())
                .as("a lost race must never reach the breaker")
                .isEqualTo(2);
        assertThat(autopilot.isEngaged()).isTrue();
        verify(taskService).startForAutopilot(next.getId(), autopilotId);
    }

    // -----------------------------------------------------------------------------------
    // 4b — one pass per engaged Autopilot
    // -----------------------------------------------------------------------------------

    /**
     * The defect this seam exists to remove, pinned. Row selection used to be {@code
     * findAll().min(oldest)} inside the service, so a tick reached exactly one Autopilot however
     * many were engaged — and downstream, where an Autopilot belongs to an organisation, every
     * organisation but the oldest would silently never run.
     *
     * <p>Writable here even though core only ever has one row: the loop is what is under test, and
     * the resolver is the seam that decides how many rows go into it.
     */
    @Test
    void tick_passesOverEveryEngagedAutopilot_notOnlyTheFirst() {
        UUID second = UUID.randomUUID();

        newService(Duration.ofMinutes(5), engaged(autopilotId, second)).tick();

        verify(autopilotRepo).acquireTickLease(eq(autopilotId), eq(THIS_INSTANCE), anyInt());
        verify(autopilotRepo).acquireTickLease(eq(second), eq(THIS_INSTANCE), anyInt());
        verify(autopilotRepo).stampTick(eq(autopilotId), any());
        verify(autopilotRepo).stampTick(eq(second), any());
        // Per-row, so two passes never hold one lease between them — which is also why the loop
        // needs no arbitration of its own.
        verify(autopilotRepo).releaseTickLease(eq(autopilotId), eq(THIS_INSTANCE));
        verify(autopilotRepo).releaseTickLease(eq(second), eq(THIS_INSTANCE));
    }

    @Test
    void tick_onePassThrowing_doesNotCostTheNextAutopilotItsPass() {
        // Downstream a pass belongs to one organisation. Abandoning the loop on the first
        // exception would turn one organisation's broken start into every other organisation's
        // outage — the same "only the first one runs" failure, arrived at from the other side.
        UUID second = UUID.randomUUID();
        AutopilotService service = newService(Duration.ofMinutes(5), engaged(autopilotId, second));
        // Stubbed after the service is built, and narrowed to the first id: the harness's own
        // any()/any() answer still serves the second.
        when(runRepo.findByAutopilotIdAndAutopilotSettledAtIsNullAndStatusIn(eq(autopilotId), any()))
                .thenThrow(new IllegalStateException("database went away"));

        assertThatThrownBy(service::tick)
                .as("the reconciler is the failure boundary, so a failed pass must still surface")
                .isInstanceOf(IllegalStateException.class);

        verify(autopilotRepo).stampTick(eq(second), any());
        verify(autopilotRepo).releaseTickLease(eq(autopilotId), eq(THIS_INSTANCE));
        verify(autopilotRepo).releaseTickLease(eq(second), eq(THIS_INSTANCE));
    }

    @Test
    void tick_withNothingEngaged_claimsNoLease() {
        // findAllEngaged() has already filtered, so an idle installation writes nothing at all on
        // every scheduler interval — no stamp, and not even a lease acquire.
        newService(Duration.ofMinutes(5), engaged()).tick();

        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
        verify(autopilotRepo, never()).stampTick(any(), any());
    }

    /**
     * The tick may only resolve through the timer-safe half of the seam.
     *
     * <p>{@code forCurrentScope()} reads request-scoped tenant state, and a scheduler thread has
     * none. Downstream that either throws — an installation whose Autopilot
     * simply stops ticking, with a stack trace nobody is watching for — or resolves to whatever
     * scope the timer defaulted to and passes over one organisation's Autopilot on every other
     * organisation's behalf.
     *
     * <p>{@code tick()} is clean today. It is asserted anyway because nothing else would notice: in
     * core both resolutions answer with the same row, so the wrong one is invisible in every other
     * test in this file.
     */
    @Test
    void tick_resolvesOnlyThroughTheTimerSafeHalfOfTheSeam() {
        RecordingResolver resolver = engaged(autopilotId, UUID.randomUUID());

        newService(Duration.ofMinutes(5), resolver).tick();

        assertThat(resolver.engagedLookups)
                .as("findAllEngaged is the tick's one route to a row")
                .isEqualTo(1);
        assertThat(resolver.requestScopedCalls)
                .as("neither forCurrentScope nor getOrCreateForCurrentScope may be reached from a timer thread")
                .isZero();
        assertThat(resolver.resourcesAsked)
                .as("the tick already holds its ids; it never resolves one from a resource")
                .isEmpty();
    }

    /** A resolver that reports exactly these Autopilots as engaged, and remembers how it was asked. */
    private static RecordingResolver engaged(UUID... ids) {
        return new RecordingResolver(List.of(ids));
    }

    /**
     * Answers like the single-tenant resolver, and counts which half of the seam each caller used.
     *
     * <p>Counting is the only way to assert this in core, where every resolution returns the same
     * row and a caller on the wrong one behaves identically.
     */
    private static final class RecordingResolver implements AutopilotResolver {

        private final List<UUID> engaged;
        private final List<String> resourcesAsked = new ArrayList<>();
        private int requestScopedCalls;
        private int engagedLookups;

        private RecordingResolver(List<UUID> engaged) {
            this.engaged = engaged;
        }

        @Override
        public Optional<UUID> forCurrentScope() {
            requestScopedCalls++;
            return engaged.stream().findFirst();
        }

        @Override
        public Resolved getOrCreateForCurrentScope() {
            // Counted in its own right rather than delegating to forCurrentScope(): both are
            // request-scoped, and a guard that only saw one of them would miss the other.
            requestScopedCalls++;
            return new Resolved(engaged.getFirst(), false);
        }

        @Override
        public Optional<UUID> forResource(String resourceType, UUID resourceId) {
            resourcesAsked.add(resourceType + ":" + resourceId);
            return engaged.stream().findFirst();
        }

        @Override
        public List<UUID> findAllEngaged() {
            engagedLookups++;
            return engaged;
        }
    }

    // -----------------------------------------------------------------------------------
    // 4b — the tick order
    // -----------------------------------------------------------------------------------

    @Test
    void tick_visitsEveryEngagedAutopilot_inTheOrderTheTickOrderChose() {
        UUID second = UUID.randomUUID();
        RecordingBinder binder = bindingBinder();
        AutopilotTickOrder reversed = engagedIds -> engagedIds.reversed();

        newService(Duration.ofMinutes(5), engaged(autopilotId, second), binder, reversed)
                .tick();

        assertThat(binder.bound)
                .as("the loop follows the tick order, and visits all of them either way")
                .containsExactly(second, autopilotId);
    }

    /**
     * The failure this guard exists for is silent. An id the ordering drops is an Autopilot that
     * stays engaged and ticking and never starts anything — no exception, no failure counted, and a
     * panel still reporting a healthy {@code last_tick_at}. Exactly the hazard {@code
     * AutopilotScopeBinder}'s "throw rather than skip" clause covers, so it gets the same answer.
     */
    @Test
    void tick_aTickOrderThatDropsAnAutopilot_throwsRatherThanSilentlySkippingIt() {
        UUID second = UUID.randomUUID();
        AutopilotTickOrder drops = engagedIds -> List.of(engagedIds.getFirst());
        AutopilotService service = newService(
                Duration.ofMinutes(5), engaged(autopilotId, second), new SingleTenantAutopilotScopeBinder(), drops);

        assertThatThrownBy(service::tick)
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("permutation");
    }

    /** A duplicate would give one Autopilot two passes, each treating the other's pods as free capacity. */
    @Test
    void tick_aTickOrderThatDuplicatesAnAutopilot_throws() {
        UUID second = UUID.randomUUID();
        AutopilotTickOrder duplicates = engagedIds -> List.of(engagedIds.getFirst(), engagedIds.getFirst());
        AutopilotService service = newService(
                Duration.ofMinutes(5),
                engaged(autopilotId, second),
                new SingleTenantAutopilotScopeBinder(),
                duplicates);

        assertThatThrownBy(service::tick)
                .as("the same count as the input is not enough — it has to be the same ids")
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("permutation");
    }

    @Test
    void tick_aTickOrderThatInventsAnAutopilot_throws() {
        AutopilotTickOrder invents = engagedIds -> {
            List<UUID> extra = new ArrayList<>(engagedIds);
            extra.add(UUID.randomUUID());
            return extra;
        };
        AutopilotService service = newService(
                Duration.ofMinutes(5), engaged(autopilotId), new SingleTenantAutopilotScopeBinder(), invents);

        assertThatThrownBy(service::tick)
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("permutation");
    }

    /** The default is only allowed to reorder, so it can never trip the guard it sits behind. */
    @Test
    void theDefaultTickOrder_alwaysReturnsAPermutation() {
        AutopilotTickOrder order = new ShufflingTickOrder();
        List<UUID> engaged =
                IntStream.range(0, 8).mapToObj(i -> UUID.randomUUID()).toList();

        for (int attempt = 0; attempt < 50; attempt++) {
            assertThat(order.order(engaged)).containsExactlyInAnyOrderElementsOf(engaged);
        }
        assertThat(order.order(List.of())).isEmpty();
    }

    /**
     * The point of shuffling: with a fixed order the same Autopilot is last on every tick forever,
     * and every replica contends for the same lease in the same sequence. Asserted over enough
     * rolls that a correct shuffle effectively never fails — 50 rolls of an 8-element list.
     */
    @Test
    void theDefaultTickOrder_doesNotAlwaysReturnTheSameOrder() {
        AutopilotTickOrder order = new ShufflingTickOrder();
        List<UUID> engaged =
                IntStream.range(0, 8).mapToObj(i -> UUID.randomUUID()).toList();

        Set<List<UUID>> seen = new HashSet<>();
        for (int attempt = 0; attempt < 50; attempt++) {
            seen.add(order.order(engaged));
        }

        assertThat(seen).hasSizeGreaterThan(1);
    }

    // -----------------------------------------------------------------------------------
    // 4c — the scope boundary
    // -----------------------------------------------------------------------------------

    @Test
    void tick_bindsAScopePerEngagedAutopilot_namedByThatAutopilotsId() {
        UUID second = UUID.randomUUID();
        RecordingBinder binder = bindingBinder();

        newService(Duration.ofMinutes(5), engaged(autopilotId, second), binder).tick();

        assertThat(binder.bound)
                .as("one scope per pass, named by the id that pass is for — the order is the tick order's "
                        + "business, and the default one is deliberately not fixed")
                .containsExactlyInAnyOrder(autopilotId, second);
        // And the pass still ran inside each of them: a binder is a wrapper, not a substitute.
        verify(autopilotRepo).stampTick(eq(autopilotId), any());
        verify(autopilotRepo).stampTick(eq(second), any());
    }

    /**
     * A scope that cannot be bound is one organisation's problem, which is why the binder call is
     * inside the existing per-pass try rather than around the loop.
     *
     * <p>Downstream this is the realistic failure: an organisation whose row has no owner, or whose
     * tenant lookup fails. Binding outside the try would turn that into every other organisation's
     * outage — the same "only some of them ever run" defect the loop already exists to prevent.
     */
    @Test
    void tick_aScopeThatCannotBeBound_costsOnlyItsOwnPass_andStillSurfaces() {
        UUID second = UUID.randomUUID();
        RecordingBinder binder = bindingBinder();
        binder.failOn(autopilotId);
        AutopilotService service = newService(Duration.ofMinutes(5), engaged(autopilotId, second), binder);

        assertThatThrownBy(service::tick)
                .as("the reconciler is the failure boundary, so a pass that never got a scope must surface")
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("no scope for");

        // In any order: the isolation being asserted is that the failing pass did not cost the
        // other one its turn, which is true whichever of them the tick order put first.
        assertThat(binder.bound).containsExactlyInAnyOrder(autopilotId, second);
        verify(autopilotRepo, never()).acquireTickLease(eq(autopilotId), any(), anyInt());
        verify(autopilotRepo).stampTick(eq(second), any());
    }

    /**
     * The structural guard, and the one that matters most here: core's binder is a pass-through, so
     * no behavioural test in this file can tell a pass that ran inside a scope from one that ran
     * outside it. This can — by handing the tick a binder that records the scope and then does
     * <strong>not</strong> run the pass. If the pass is reachable any other way, something happens,
     * and something happening is the failure.
     *
     * <p>What it protects is a later edit, not today's code: {@code tick()} calling {@code tickOne}
     * directly, or "just this once, outside the binder" alongside it. Both are invisible in core —
     * every test here would still pass — and downstream both are an organisation whose Autopilot
     * throws on every start until the breaker disengages it.
     *
     * <p>If this fails, do not relax it — the unbound pass is the regression.
     */
    @Test
    void tick_reachesThePassOnlyThroughTheScopeBinder() {
        UUID second = UUID.randomUUID();
        RecordingBinder binder = recordingBinderThatNeverRunsThePass();
        task(story(epic("E")), "Ready", WorkItemStatus.backlog, Readiness.READY);

        newService(Duration.ofMinutes(5), engaged(autopilotId, second), binder).tick();

        assertThat(binder.bound)
                .as("invoked once per engaged Autopilot — the count the assertions below are measured against, "
                        + "and a count is all this needs: the order is the tick order's business")
                .containsExactlyInAnyOrder(autopilotId, second);
        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
        verify(autopilotRepo, never()).stampTick(any(), any());
        verify(taskService, never()).startForAutopilot(any(), any());
        verify(eventPublisher, never()).publishAutopilotChanged(any(), any());
    }

    /** A binder that runs the pass, as a downstream one would once it has bound its scope. */
    private static RecordingBinder bindingBinder() {
        return new RecordingBinder(true);
    }

    /**
     * A binder that records and returns. Nothing else may run the pass, so under this binder a tick
     * must have no effect at all.
     */
    private static RecordingBinder recordingBinderThatNeverRunsThePass() {
        return new RecordingBinder(false);
    }

    /** Stands in for a downstream binder, and remembers which scopes it was asked for. */
    private static final class RecordingBinder implements AutopilotScopeBinder {

        private final boolean runsThePass;
        private final List<UUID> bound = new ArrayList<>();
        private final Set<UUID> cannotBind = new HashSet<>();

        private RecordingBinder(boolean runsThePass) {
            this.runsThePass = runsThePass;
        }

        /** Makes binding fail for one Autopilot, the way a missing tenant mapping would. */
        void failOn(UUID autopilotId) {
            cannotBind.add(autopilotId);
        }

        @Override
        public void runInScopeOf(UUID autopilotId, Runnable pass) {
            bound.add(autopilotId);
            if (cannotBind.contains(autopilotId)) {
                throw new IllegalStateException("no scope for " + autopilotId);
            }
            if (runsThePass) {
                pass.run();
            }
        }
    }

    // -----------------------------------------------------------------------------------
    // 5 — a stop that lands mid-pass
    // -----------------------------------------------------------------------------------

    @Test
    void tick_disengagedMidPass_startsNothingFurther() {
        // New behaviour, and the reason the emergency stop no longer has to be fast to be
        // effective: previously a pass that had begun ran to the end of its slots whatever a human
        // did, because `engaged` was read once. It is now re-read before every start.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task second = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenAnswer(invocation -> {
            autopilot.setEngaged(false);
            return null;
        });

        newService().tick();

        verify(taskService).startForAutopilot(first.getId(), autopilotId);
        verify(taskService, never()).startForAutopilot(eq(second.getId()), any());
    }

    @Test
    void tick_disengagedMidPass_publishesTheStopRatherThanTheRowThePassBeganWith() {
        // The UI renders STOMP payloads directly, so a stale `engaged: true` here flips the panel
        // back to "Engaged" moments after the user stopped it — while they are watching to confirm
        // the stop worked. Phase 4 re-reads for exactly this.
        Task first = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(taskService.startForAutopilot(eq(first.getId()), any())).thenAnswer(invocation -> {
            autopilot.setEngaged(false);
            return null;
        });

        AutopilotStatusResponse published = tickAndCapturePublished();

        assertThat(published.engaged())
                .as("the published payload must reflect the row, not the tick's copy of it")
                .isFalse();
        assertThat(published.whyIdle()).containsExactly("Autopilot is not engaged");
    }

    // -----------------------------------------------------------------------------------
    // 6 — ordering
    // -----------------------------------------------------------------------------------

    @Test
    void tick_aHigherPriorityEpicOutranksAnEpicWithARunInFlight() {
        EpicFixture high = epic("High", Priority.high);
        EpicFixture low = epic("Low", Priority.low);
        StoryFixture highStory = story(high);
        StoryFixture lowStory = story(low);
        Task highPriority = task(highStory, "High priority", WorkItemStatus.backlog, Readiness.READY);
        Task sameEpicAsRun = task(lowStory, "Same Epic as the run in flight", WorkItemStatus.backlog, Readiness.READY);

        Task inFlightTask = task(lowStory, "Already running", WorkItemStatus.in_progress, Readiness.READY);
        run(WorkflowRunStatus.running, inFlightTask.getId());
        autopilot.setMaxParallel(2);

        newService().tick();

        verify(taskService).startForAutopilot(highPriority.getId(), autopilotId);
        verify(taskService, never()).startForAutopilot(eq(sameEpicAsRun.getId()), any());
    }

    @Test
    void tick_amongEqualPriorityEpics_continuesTheStartedOneWithNothingInFlight() {
        // The started Epic is the newer one and has no live run, so neither creation order nor
        // what is in flight can explain the pick — only the Epic's own progress can. Neither
        // Story has a spec, so a delivered Task is the only started signal in play.
        EpicFixture untouched = epic("Untouched", Priority.high);
        EpicFixture started = epic("Started", Priority.high);
        ReflectionTestUtils.setField(untouched.epic(), "createdAt", Instant.parse("2026-01-01T00:00:00Z"));
        ReflectionTestUtils.setField(started.epic(), "createdAt", Instant.parse("2026-02-01T00:00:00Z"));
        StoryFixture untouchedStory = undesignedStory(untouched);
        task(untouchedStory, "Untouched", WorkItemStatus.backlog, Readiness.READY);
        StoryFixture startedStory = undesignedStory(started);
        task(startedStory, "Delivered", WorkItemStatus.done, Readiness.READY);
        task(startedStory, "Next in the started Epic", WorkItemStatus.backlog, Readiness.READY);

        newService().tick();

        verify(storyDesignService).startDesignForAutopilot(startedStory.story().getId(), autopilotId);
        verify(storyDesignService, never())
                .startDesignForAutopilot(eq(untouchedStory.story().getId()), any());
    }

    @Test
    void frontier_storyWithAnApprovedSpecRanksAsStarted_whileAllItsTasksAreStillBacklog() {
        // Ties on priority and target date, so only "started" can put the newer, designed Story
        // ahead of the older Story whose design is still to run.
        EpicFixture e = epic("E");
        StoryFixture undesigned = undesignedStory(e);
        task(undesigned, "Waits on the design", WorkItemStatus.backlog, Readiness.READY);
        StoryFixture designed = story(e);
        Task ready = task(designed, "Ready", WorkItemStatus.backlog, Readiness.READY);
        ReflectionTestUtils.setField(undesigned.story(), "createdAt", Instant.parse("2026-01-01T00:00:00Z"));
        ReflectionTestUtils.setField(designed.story(), "createdAt", Instant.parse("2026-02-01T00:00:00Z"));

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp())
                .extracting(AutopilotTaskRef::taskId, AutopilotTaskRef::storyId, AutopilotTaskRef::kind)
                .containsExactly(
                        tuple(ready.getId(), designed.story().getId(), "task"),
                        tuple(null, undesigned.story().getId(), "design_story"));
    }

    @Test
    void frontier_storyWithAnOpenDesignRunStartsItsEpic() {
        // A Story under design yields no item, so the Epic level is where it shows: E2 is newer, and
        // only the design run in flight under it can put Y's design ahead of E1's Z.
        EpicFixture e1 = epic("E1");
        StoryFixture z = undesignedStory(e1);
        EpicFixture e2 = epic("E2");
        StoryFixture x = story(e2);
        designInFlight(x);
        StoryFixture y = undesignedStory(e2);
        ReflectionTestUtils.setField(e1.epic(), "createdAt", Instant.parse("2026-01-01T00:00:00Z"));
        ReflectionTestUtils.setField(e2.epic(), "createdAt", Instant.parse("2026-02-01T00:00:00Z"));

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp())
                .extracting(AutopilotTaskRef::storyId)
                .containsExactly(y.story().getId(), z.story().getId());
    }

    @Test
    void frontier_storyWhoseOnlyDesignRunFailed_doesNotStartItsEpic() {
        // The failed Story is held for a human, not in progress: E2 is newer, so if the failed run
        // counted, Y's design would jump ahead of E1's Z.
        EpicFixture e1 = epic("E1");
        StoryFixture z = undesignedStory(e1);
        EpicFixture e2 = epic("E2");
        StoryFixture failed = undesignedStory(e2);
        StoryFixture y = undesignedStory(e2);
        ReflectionTestUtils.setField(e1.epic(), "createdAt", Instant.parse("2026-01-01T00:00:00Z"));
        ReflectionTestUtils.setField(e2.epic(), "createdAt", Instant.parse("2026-02-01T00:00:00Z"));
        pastDesignRun(failed, WorkflowRunStatus.failed, Instant.parse("2026-02-02T00:00:00Z"));

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp())
                .extracting(AutopilotTaskRef::storyId)
                .containsExactly(z.story().getId(), y.story().getId());
    }

    // -----------------------------------------------------------------------------------
    // 7 — the four reported lists
    // -----------------------------------------------------------------------------------

    @Test
    void getStatus_nextUp_isTheOrderedFrontier() {
        EpicFixture high = epic("High", Priority.high);
        EpicFixture low = epic("Low", Priority.low);
        Task second = task(story(low), "Second", WorkItemStatus.backlog, Readiness.READY);
        Task first = task(story(high), "First", WorkItemStatus.backlog, Readiness.READY);
        task(story(low), "Blocked", WorkItemStatus.backlog, Readiness.BLOCKED);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp()).extracting(AutopilotTaskRef::taskId).containsExactly(first.getId(), second.getId());
        assertThat(status.nextUp()).allMatch(ref -> ref.runId() == null);
    }

    @Test
    void tick_nextUp_excludesWhatThisTickJustStarted() {
        Task started = task(story(epic("High", Priority.high)), "First", WorkItemStatus.backlog, Readiness.READY);
        Task queued = task(story(epic("Low", Priority.low)), "Second", WorkItemStatus.backlog, Readiness.READY);

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(taskService).startForAutopilot(started.getId(), autopilotId);
        // The frontier was swept before any of them moved out of backlog, so excluding by id is
        // what keeps nextUp honest without a second sweep.
        assertThat(published.nextUp()).extracting(AutopilotTaskRef::taskId).containsExactly(queued.getId());
    }

    @Test
    void getStatus_awaitingYou_listsRunsParkedOnAHuman() {
        StoryFixture s = story(epic("E"));
        Task parked = task(s, "Parked", WorkItemStatus.in_progress, Readiness.READY);
        WorkflowRun gate = run(WorkflowRunStatus.awaiting_human, parked.getId());
        run(WorkflowRunStatus.running, parked.getId());

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.awaitingYou()).extracting(AutopilotTaskRef::runId).containsExactly(gate.getId());
        assertThat(status.awaitingYou()).allMatch(ref -> "Parked".equals(ref.title()));
        assertThat(status.inFlight()).as("only the running run occupies a slot").isEqualTo(1);
    }

    @Test
    void getStatus_needsAttention_listsRunsHeldForRetry() {
        StoryFixture s = story(epic("E"));
        Task failed = task(s, "Failed", WorkItemStatus.in_progress, Readiness.READY);
        WorkflowRun retry = run(WorkflowRunStatus.awaiting_retry, failed.getId());
        retry.setAutopilotSettledAt(Instant.now());

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.needsAttention())
                .extracting(AutopilotTaskRef::runId, AutopilotTaskRef::status)
                .containsExactly(tuple(retry.getId(), "awaiting_retry"));
        assertThat(status.awaitingYou()).isEmpty();
    }

    @Test
    void getStatus_whyIdle_namesAnEmptyEpicThatIsBlockingWork() {
        // An empty container is never satisfied, so anything it blocks stays blocked
        // forever. The alternative to saying so is silence — the Autopilot simply never picks the
        // work up, and nothing explains why.
        EpicFixture billing = epic("Billing");
        EpicFixture work = epic("Work");
        Task blocked = task(story(work), "Blocked by Billing", WorkItemStatus.backlog, Readiness.BLOCKED);
        blocks(billing.epic.getId(), BlockableItemType.epic, blocked.getId());

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle()).contains("Epic 'Billing' — no tasks defined");
    }

    @Test
    void getStatus_whyIdle_ignoresAnEmptyEpicThatBlocksNothing() {
        epic("Half-planned");
        StoryFixture s = story(epic("Work"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle()).noneMatch(reason -> reason.contains("no tasks defined"));
    }

    @Test
    void getStatus_whyIdle_namesARunStuckInPending() {
        // RunService starts the Temporal workflow from an afterCommit hook. If that throws, the
        // row commits as `pending` with nothing left to advance it — and `pending` holds a slot,
        // so at the default maxParallel = 1 the Autopilot idles permanently.
        StoryFixture s = story(epic("E"));
        Task task = task(s, "Stuck", WorkItemStatus.in_progress, Readiness.READY);
        WorkflowRun stuck = run(WorkflowRunStatus.pending, task.getId());
        ReflectionTestUtils.setField(stuck, "createdAt", Instant.now().minus(Duration.ofMinutes(40)));

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle())
                .anyMatch(reason -> reason.contains(stuck.getId().toString())
                        && reason.contains("pending")
                        && reason.contains("holding a slot"));
    }

    @Test
    void getStatus_whyIdle_saysNothingIsReadyWhenEveryBacklogTaskIsBlocked() {
        StoryFixture s = story(epic("E"));
        task(s, "Blocked", WorkItemStatus.backlog, Readiness.BLOCKED);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle()).contains("No ready work — all 1 backlog Task(s) are blocked");
    }

    @Test
    void getStatus_whyIdle_saysTasksWaitOnStoryDesign_ratherThanBlocked() {
        StoryFixture s = story(epic("E"));
        task(s, "Waiting on design", WorkItemStatus.backlog, Readiness.READY);
        designInFlight(s);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp()).isEmpty();
        assertThat(status.whyIdle())
                .contains("No ready work — all 1 backlog Task(s) wait on Story design")
                .noneMatch(reason -> reason.contains("blocked"));
    }

    @Test
    void getStatus_whyIdle_countsBlockedTasksApartFromTasksWaitingOnDesign() {
        EpicFixture e = epic("E");
        StoryFixture revising = story(e);
        task(revising, "Waiting on the revision", WorkItemStatus.backlog, Readiness.READY);
        task(revising, "Blocked under the revision", WorkItemStatus.backlog, Readiness.BLOCKED);
        underRevision(revising);
        StoryFixture designed = story(e);
        task(designed, "Blocked", WorkItemStatus.backlog, Readiness.BLOCKED);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle())
                .contains("No ready work — 2 backlog Task(s) are blocked and 1 wait on Story design");
    }

    @Test
    void getStatus_whyIdle_saysAtCapacityWhenEverySlotIsInUse() {
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        run(WorkflowRunStatus.running, null);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle()).contains("At capacity — 1 of 1 slot(s) in use");
        assertThat(status.slots()).isZero();
    }

    @Test
    void tick_whyIdle_reportsQuotaBackPressure() {
        StoryFixture s = story(epic("E"));
        Task first = task(s, "First", WorkItemStatus.backlog, Readiness.READY);
        when(taskService.startForAutopilot(eq(first.getId()), any()))
                .thenThrow(new QuotaExceededException("Run quota reached"));

        AutopilotStatusResponse published = tickAndCapturePublished();

        assertThat(published.whyIdle()).contains("Held back by a quota: Run quota reached");
    }

    @Test
    void getStatus_whenDisengaged_saysSoAndOffersNoFrontier() {
        autopilot.setEngaged(false);
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.whyIdle()).containsExactly("Autopilot is not engaged");
        assertThat(status.nextUp()).isEmpty();
        verifyNoInteractions(candidateSource);
    }

    // -----------------------------------------------------------------------------------
    // 8 — read and mutate
    // -----------------------------------------------------------------------------------

    @Test
    void getStatus_withNoRow_returnsSyntheticDisengagedWithoutInserting() {
        autopilot = null;

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.engaged()).isFalse();
        assertThat(status.maxParallel()).isEqualTo(1);
        assertThat(status.whyIdle()).containsExactly("Autopilot has never been configured");
        assertThat(status.nextUp()).isEmpty();
        assertThat(status.lastTickAt()).isNull();
        verify(autopilotRepo, never()).insertDefaults(any());
    }

    @Test
    void engage_withNoRow_insertsRowAndClearsFailureState() {
        autopilot = null;

        AutopilotStatusResponse status = newService().engage();

        assertThat(status.engaged()).isTrue();
        assertThat(status.consecutiveFailures()).isZero();
        assertThat(status.disengagedReason()).isNull();
        verify(autopilotRepo).insertDefaults(any());
        verify(eventPublisher).publishAutopilotChanged(any(), eq(status));
    }

    @Test
    void engage_stampsLastTickAt() {
        // Otherwise the panel's "last tick" reads as a time from before the Autopilot was even on.
        autopilot.setEngaged(false);
        autopilot.setConsecutiveFailures(3);
        autopilot.setDisengagedReason("Disengaged after 3 consecutive failures");
        autopilot.setLastTickAt(null);

        AutopilotStatusResponse status = newService().engage();

        assertThat(status.lastTickAt()).isNotNull();
        assertThat(autopilot.getConsecutiveFailures()).isZero();
        assertThat(autopilot.getDisengagedReason()).isNull();
    }

    @Test
    void engage_afterAStop_turnsItBackOn() {
        // No witness, no 409: engage is one statement and waits on nothing, so the later of two
        // clicks is simply the later statement.
        autopilot.setEngaged(false);

        assertThat(newService().engage().engaged()).isTrue();
    }

    @Test
    void disengage_clearsTheFaultBannerAndTouchesNoRuns() {
        autopilot.setDisengagedReason("Disengaged after 3 consecutive failures");
        StoryFixture s = story(epic("E"));
        Task running = task(s, "Running", WorkItemStatus.in_progress, Readiness.READY);
        run(WorkflowRunStatus.running, running.getId());

        AutopilotStatusResponse status = newService().disengage();

        assertThat(status.engaged()).isFalse();
        assertThat(status.disengagedReason())
                .as("a human switching it off is not a fault")
                .isNull();
        assertThat(status.inFlight()).as("work already started stays started").isEqualTo(1);
        verify(taskService, never()).startForAutopilot(any(), any());
    }

    @Test
    void update_setsMaxParallelAndPublishes() {
        AutopilotStatusResponse status = newService().update(4, null);

        assertThat(status.maxParallel()).isEqualTo(4);
        assertThat(status.slots()).isEqualTo(4);
        verify(eventPublisher).publishAutopilotChanged(eq(autopilotId), eq(status));
    }

    @Test
    void update_withNullMaxParallel_leavesItAlone() {
        autopilot.setMaxParallel(3);

        assertThat(newService().update(null, null).maxParallel()).isEqualTo(3);
        verify(autopilotRepo, never()).setMaxParallel(any(), anyInt(), any());
    }

    @Test
    void update_belowOne_isRejected() {
        AutopilotService service = newService();

        assertThatThrownBy(() -> service.update(0, null)).isInstanceOf(BadRequestException.class);
        verify(autopilotRepo, never()).setMaxParallel(any(), anyInt(), any());
    }

    // -----------------------------------------------------------------------------------
    // 8b — the max_awaiting_human ceiling
    // -----------------------------------------------------------------------------------

    @Test
    void update_setsMaxAwaitingHumanIndependentlyOfMaxParallel() {
        autopilot.setMaxParallel(3);

        AutopilotStatusResponse status = newService().update(null, 5);

        assertThat(status.maxAwaitingHuman()).isEqualTo(5);
        assertThat(status.maxParallel())
                .as("the two ceilings are independent settings")
                .isEqualTo(3);
        verify(autopilotRepo, never()).setMaxParallel(any(), anyInt(), any());
    }

    @Test
    void update_partialUpdate_leavesTheOtherFieldUnchanged() {
        autopilot.setMaxParallel(2);
        autopilot.setMaxAwaitingHuman(4);

        AutopilotStatusResponse status = newService().update(7, null);

        assertThat(status.maxParallel()).isEqualTo(7);
        assertThat(status.maxAwaitingHuman())
                .as("a null maxAwaitingHuman in the same PATCH must not touch it")
                .isEqualTo(4);
        verify(autopilotRepo, never()).setMaxAwaitingHuman(any(), anyInt(), any());
    }

    @Test
    void update_negativeMaxAwaitingHuman_isRejected() {
        AutopilotService service = newService();

        assertThatThrownBy(() -> service.update(null, -1)).isInstanceOf(BadRequestException.class);
        verify(autopilotRepo, never()).setMaxAwaitingHuman(any(), anyInt(), any());
    }

    @Test
    void update_maxAwaitingHumanZero_isAccepted() {
        // 0 is the unlimited sentinel, not a value below the floor — the validation is >= 0, not
        // >= 1 as maxParallel's is.
        AutopilotStatusResponse status = newService().update(null, 0);

        assertThat(status.maxAwaitingHuman()).isZero();
    }

    @Test
    void tick_awaitingHumanCeilingReached_startsNothingAndReportsWhyIdle() {
        // Three runs already parked on a human at a ceiling of 3: the start loop must not launch
        // the READY Task below, and the reason must be legible on the published status.
        StoryFixture s = story(epic("E"));
        task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxAwaitingHuman(3);
        run(WorkflowRunStatus.awaiting_human, null);
        run(WorkflowRunStatus.paused, null);
        run(WorkflowRunStatus.awaiting_human, null);

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(taskService, never()).startForAutopilot(any(), any());
        assertThat(published.awaitingHuman()).isEqualTo(3);
        assertThat(published.maxAwaitingHuman()).isEqualTo(3);
        assertThat(published.whyIdle()).contains("At awaiting-human capacity — 3 of 3 awaiting human");
        // A throttle, never a disengage: the ceiling must not touch the failure breaker.
        assertThat(published.engaged()).isTrue();
        assertThat(autopilot.getConsecutiveFailures()).isZero();
    }

    @Test
    void tick_awaitingHumanCeilingOfZero_meansUnlimited_startsProceedRegardless() {
        // 0 is the unlimited sentinel: parked runs pile up past any count and the start loop still
        // launches, because the ceiling check is skipped entirely rather than compared against 0.
        StoryFixture s = story(epic("E"));
        Task ready = task(s, "Ready", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxAwaitingHuman(0);
        run(WorkflowRunStatus.awaiting_human, null);
        run(WorkflowRunStatus.paused, null);

        newService().tick();

        verify(taskService).startForAutopilot(ready.getId(), autopilotId);
    }

    @Test
    void getStatus_reportsMaxAwaitingHumanAndAwaitingHumanCount() {
        autopilot.setMaxAwaitingHuman(2);
        run(WorkflowRunStatus.awaiting_human, null);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.maxAwaitingHuman()).isEqualTo(2);
        assertThat(status.awaitingHuman()).isEqualTo(1);
    }

    @Test
    void mutatingWhenNoRowExists_insertsThenAppliesTheStatement() {
        // Two statements rather than an entity save: get-or-create, then the change that was
        // actually asked for.
        autopilot = null;

        newService().engage();

        InOrder inOrder = inOrder(autopilotRepo);
        inOrder.verify(autopilotRepo).insertDefaults(any());
        inOrder.verify(autopilotRepo).engage(any(), any());
    }

    /**
     * The insert gives the row an owner, and the service is what says so.
     *
     * <p>Published here rather than by the resolver on purpose. The resolver is a seam: an
     * implementation that forgot to publish would create the row, return 200, and leave the
     * ownership row silently absent — a convention nobody can see being broken. Reporting {@code
     * created} is all a resolver can get wrong, and getting that wrong is loud.
     */
    @Test
    void creatingTheRow_publishesTheOwnershipEvent() {
        autopilot = null;

        newService().engage();

        assertThat(ownershipEvents)
                .as("\"autopilot\" is the resource type the ownership writer switches on")
                .containsExactly(MappableCreated.of("autopilot", autopilot.getId()));
    }

    /**
     * The ownership event has to land in the same transaction as the insert, and that rests on two
     * things: the publish being synchronous and inside {@code ensureRow} (which {@link
     * #creatingTheRow_publishesTheOwnershipEvent()} observes, since the event arrives during the
     * call rather than after it), and every route to {@code ensureRow} carrying a transaction. This
     * is the second.
     *
     * <p>The transaction itself is watched for real in {@code
     * AutopilotServiceIntegrationTest#creatingTheRow_publishesTheOwnershipEventWhileATransactionIsActive}.
     * This guard is the half that test cannot give: it covers a method nobody has written yet.
     *
     * <p>If a mutator loses its annotation, the insert commits on its own and the event fires
     * against no transaction — a row that keeps its owner even when the request rolls back, or
     * loses it when the publish fails.
     */
    @Test
    void everyPublicMethodExceptTickJoinsItsCallersTransaction() {
        List<Method> shouldBeTransactional = Arrays.stream(AutopilotService.class.getDeclaredMethods())
                .filter(method -> Modifier.isPublic(method.getModifiers()))
                .filter(method -> !method.isSynthetic())
                // The two public methods that must NOT be, asserted by
                // tickCarriesNoTransactionalAnnotation. Both own their transaction boundaries — four
                // short transactions plus the lease — so an ambient one would merge them. Matched on
                // signature and not just name: a future tick(UUID) is a different method with
                // different obligations, and exempting it by name alone would hand it the carve-out.
                .filter(method -> !(("tick".equals(method.getName()) || "tickCurrentScope".equals(method.getName()))
                        && method.getParameterCount() == 0))
                .toList();

        assertThat(shouldBeTransactional)
                .as("derived from the class, so an empty set would mean the derivation broke, not that it passed")
                .isNotEmpty();
        assertThat(shouldBeTransactional).allSatisfy(method -> {
            Transactional annotation = method.getAnnotation(Transactional.class);
            assertThat(annotation)
                    .as(
                            "%s must join its caller's transaction, or the insert commits without its owner",
                            method.getName())
                    .isNotNull();
            // Presence is not the property; propagation is. REQUIRES_NEW would satisfy an
            // is-annotated check while suspending the caller's transaction and committing the
            // insert on its own — the row durable before the ownership event, and no longer rolled
            // back with it. That is the orphan case wearing the annotation that was meant to
            // prevent it.
            assertThat(annotation.propagation())
                    .as("%s must not open a transaction of its own", method.getName())
                    .isEqualTo(Propagation.REQUIRED);
        });
    }

    /**
     * The same property one level down. The guard above covers the service's methods; a statement
     * that opened its own transaction would defeat it from underneath — {@code insertDefaults} on
     * {@code REQUIRES_NEW} commits the row before the ownership event is published, and no longer
     * rolls back with a failing listener, which is the orphan-without-an-owner case again.
     *
     * <p>Derived over every {@code @Modifying} statement rather than named ones, because the same
     * reasoning applies to all of them: a phase's writes are atomic only while they share the
     * phase's transaction.
     */
    @Test
    void everyModifyingStatementJoinsItsCallersTransaction() {
        List<Method> statements = Arrays.stream(AutopilotRepository.class.getDeclaredMethods())
                .filter(method -> method.isAnnotationPresent(Modifying.class))
                .toList();

        assertThat(statements)
                .as("derived from the interface, so an empty set would mean the derivation broke")
                .isNotEmpty();
        assertThat(statements).allSatisfy(method -> {
            Transactional annotation = method.getAnnotation(Transactional.class);
            assertThat(annotation)
                    .as("%s must join the phase transaction it is issued from", method.getName())
                    .isNotNull();
            assertThat(annotation.propagation())
                    .as("%s must not commit independently of the phase that issued it", method.getName())
                    .isEqualTo(Propagation.REQUIRED);
        });
    }

    @Test
    void mutatingAnExistingRow_publishesNoOwnershipEvent() {
        // One row, one owner. `created` is false for every mutation after the first, so a panel
        // left open on Engage/Disengage does not republish ownership on every click.
        AutopilotService service = newService();

        service.engage();
        service.update(3, null);
        service.disengage();

        assertThat(ownershipEvents)
                .as("nothing was created, so nothing acquired an owner")
                .isEmpty();
    }

    // -----------------------------------------------------------------------------------
    // 9 — the regression guard
    // -----------------------------------------------------------------------------------

    @Test
    void aTickLeaseTtlBelowTheFloor_refusesToStartRatherThanBrickingTheAutopilotSilently() {
        // The failure this prevents has no symptom. A sub-second TTL writes a lease that is
        // already expired, so every renewal returns 0 and every pass abandons — but phase 1 has
        // already stamped last_tick_at by then, so the panel reports a healthy tick forever while
        // nothing is ever started. Truncation makes it worse: Duration.toSeconds() turns PT0.5S
        // into a zero-second lease. Boot is the only place an operator can be told.
        assertThatThrownBy(() -> newService(Duration.ofMillis(500)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("tick-lease-ttl")
                .hasMessageContaining("start nothing, ever");

        assertThatThrownBy(() -> newService(Duration.ofSeconds(29))).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void theFloorItselfIsAccepted() {
        // The boundary, so the guard cannot drift into rejecting the value it documents.
        assertThat(newService(Duration.ofSeconds(30))).isNotNull();
    }

    @Test
    void tickCarriesNoTransactionalAnnotation() throws NoSuchMethodException {
        // The companion to the runtime assertion below. Both TransactionTemplates are
        // PROPAGATION_REQUIRED, so a @Transactional here — or on the class — would merge all four
        // phases, every startForAutopilot, and the lease's own acquire and release into one long
        // transaction: the exact defect this structure removes, reintroduced with no test failing.
        // A phase exception would then poison the release in the finally, rolling it back and
        // leaking the lease for a full TTL.
        //
        // If this fails, do not delete the assertion — the annotation is the regression.
        assertThat(AutopilotService.class.getAnnotation(Transactional.class))
                .as("a class-level @Transactional would wrap tick() just as surely as a method-level one")
                .isNull();
        assertThat(AutopilotService.class.getMethod("tick").getAnnotation(Transactional.class))
                .as("tick() must own its transaction boundaries, not inherit one")
                .isNull();
        assertThat(AutopilotService.class.getMethod("tickCurrentScope").getAnnotation(Transactional.class))
                .as("the manual tick runs the same lease-plus-four-phases pass and must own its boundaries too")
                .isNull();
    }

    @Test
    void tick_insideAnAmbientTransaction_failsLoudlyRatherThanCollapsingThePhases() {
        // The annotation guard above cannot see a transactional *caller*. This one can: propagation
        // has no way to say "there must be no parent", so the assertion is the enforcement.
        story(epic("E"));
        AutopilotService service = newService();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertThatThrownBy(service::tick)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("must not run inside a transaction");
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(false);
        }
        verify(autopilotRepo, never()).acquireTickLease(any(), any(), anyInt());
    }

    @Test
    void nothingCanWriteTheAutopilotRowThroughTheEntity() {
        // The whole design in one assertion. Three rounds of concurrency fixes on this row were
        // the same defect at different offsets — a read-modify-write patched with ordering tools
        // that cannot express "valid only if nobody changed the row since I read it". Every write
        // is now a single statement, and the protection is structural: there is no save on this
        // repository to forget to avoid, and no EntityManager in the service to merge one back.
        //
        // If this fails, someone has re-added an entity write path. Do not delete the assertion —
        // the path is the regression.
        assertThat(Arrays.stream(AutopilotRepository.class.getMethods()).map(Method::getName))
                .as("AutopilotRepository must expose no entity write path — see its javadoc")
                .doesNotContain("save", "saveAll", "saveAndFlush", "saveAllAndFlush", "flush", "delete", "deleteAll");

        assertThat(AutopilotService.class.getDeclaredConstructors()[0].getParameterTypes())
                .as("an EntityManager here would put persist/merge back within reach")
                .doesNotContain(jakarta.persistence.EntityManager.class);
    }

    // -----------------------------------------------------------------------------------
    // 10 — Story design
    // -----------------------------------------------------------------------------------

    @Test
    void frontier_undesignedStoryInFocusedEpic_isStartedBeforeOtherEpicsTasks() {
        // The focused Epic's next work is its Story's design, so the tick stays in that Epic
        // rather than moving on to another Epic's ready Task.
        StoryFixture undesigned = undesignedStory(epic("Focused", Priority.high));
        task(undesigned, "Waits on the design", WorkItemStatus.backlog, Readiness.READY);
        Task elsewhere =
                task(story(epic("Other", Priority.low)), "Ready elsewhere", WorkItemStatus.backlog, Readiness.READY);

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(storyDesignService).startDesignForAutopilot(undesigned.story().getId(), autopilotId);
        verify(taskService, never()).startForAutopilot(any(), any());
        assertThat(published.nextUp())
                .as("the design this tick started is no longer next up")
                .extracting(AutopilotTaskRef::taskId)
                .containsExactly(elsewhere.getId());
    }

    @Test
    void frontier_storyWithNoTasks_isDesignable() {
        // Its breakdown is what creates the Tasks, so waiting for one would wait forever.
        StoryFixture empty = undesignedStory(epic("E"));

        newService().tick();

        verify(storyDesignService).startDesignForAutopilot(empty.story().getId(), autopilotId);
    }

    @Test
    void frontier_blockerWithApprovedSpec_allowsDesign() {
        // Design waits on the blocker's design, not its delivered code: its Task is still backlog.
        EpicFixture e = epic("E");
        StoryFixture blocker = story(e);
        task(blocker, "Not delivered yet", WorkItemStatus.backlog, Readiness.READY);
        StoryFixture dependent = undesignedStory(e);
        blocks(
                blocker.story().getId(),
                BlockableItemType.story,
                dependent.story().getId(),
                BlockableItemType.story);
        autopilot.setMaxParallel(2);

        newService().tick();

        verify(storyDesignService).startDesignForAutopilot(dependent.story().getId(), autopilotId);
    }

    @Test
    void frontier_blockerInAnotherEpicWithApprovedSpec_allowsDesign() {
        // The blocker's Epic is not swept, so only the version lookup for blockers can find its spec.
        StoryFixture dependent = undesignedStory(epic("E"));
        Story blocker = storyInAnUnsweptEpic();
        specVersions.put(blocker.getId(), 1);
        blocks(blocker.getId(), BlockableItemType.story, dependent.story().getId(), BlockableItemType.story);

        newService().tick();

        verify(storyDesignService).startDesignForAutopilot(dependent.story().getId(), autopilotId);
    }

    @Test
    void frontier_blockerInAnotherEpicWithoutSpec_blocksDesign() {
        StoryFixture dependent = undesignedStory(epic("E"));
        Story blocker = storyInAnUnsweptEpic();
        blocks(blocker.getId(), BlockableItemType.story, dependent.story().getId(), BlockableItemType.story);

        newService().tick();

        verify(storyDesignService, never()).startDesignForAutopilot(any(), any());
    }

    @Test
    void frontier_blockerWithoutSpec_blocksDesign() {
        EpicFixture e = epic("E");
        StoryFixture blocker = undesignedStory(e);
        task(blocker, "Not delivered", WorkItemStatus.backlog, Readiness.READY);
        StoryFixture dependent = undesignedStory(e);
        blocks(
                blocker.story().getId(),
                BlockableItemType.story,
                dependent.story().getId(),
                BlockableItemType.story);
        autopilot.setMaxParallel(2);

        newService().tick();

        verify(storyDesignService).startDesignForAutopilot(blocker.story().getId(), autopilotId);
        verify(storyDesignService, never())
                .startDesignForAutopilot(eq(dependent.story().getId()), any());
    }

    @Test
    void frontier_storyWithOpenDesignRun_notDesignable() {
        StoryFixture designing = story(epic("E"));
        task(designing, "Waits on the design", WorkItemStatus.backlog, Readiness.READY);
        designInFlight(designing);
        designRun(WorkflowRunStatus.awaiting_human, designing.story().getId());

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(storyDesignService, never()).startDesignForAutopilot(any(), any());
        verify(taskService, never()).startForAutopilot(any(), any());
        assertThat(published.whyIdle()).contains("No ready work — all 1 backlog Task(s) wait on Story design");
    }

    @Test
    void start_designConflict_isNoteNotFailure() {
        // A human clicked Design first, or another instance did: the roadmap moved, the platform
        // did not fail, and the next item still gets its start.
        StoryFixture contended = undesignedStory(epic("High", Priority.high));
        contended.story().setTitle("Contended");
        Task next = task(story(epic("Low", Priority.low)), "Next", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setConsecutiveFailures(2);
        when(storyDesignService.startDesignForAutopilot(eq(contended.story().getId()), any()))
                .thenThrow(new ConflictException("Story already has an open design run"));

        AutopilotStatusResponse published = tickAndCapturePublished();

        assertThat(autopilot.getConsecutiveFailures())
                .as("a lost race must never reach the breaker")
                .isEqualTo(2);
        assertThat(autopilot.isEngaged()).isTrue();
        verify(taskService).startForAutopilot(next.getId(), autopilotId);
        assertThat(published.whyIdle())
                .anyMatch(reason -> reason.contains("'Contended'") && reason.contains("no longer startable"));
    }

    @Test
    void start_designQuotaExceeded_stopsPass() {
        StoryFixture held = undesignedStory(epic("High", Priority.high));
        task(story(epic("Low", Priority.low)), "Next", WorkItemStatus.backlog, Readiness.READY);
        autopilot.setMaxParallel(2);
        when(storyDesignService.startDesignForAutopilot(eq(held.story().getId()), any()))
                .thenThrow(new QuotaExceededException("Run quota reached"));

        AutopilotStatusResponse published = tickAndCapturePublished();

        assertThat(autopilot.getConsecutiveFailures()).isZero();
        verify(taskService, never()).startForAutopilot(any(), any());
        assertThat(published.whyIdle()).contains("Held back by a quota: Run quota reached");
    }

    @Test
    void start_designThrows_countsAsAFailure() {
        StoryFixture broken = undesignedStory(epic("E"));
        when(storyDesignService.startDesignForAutopilot(eq(broken.story().getId()), any()))
                .thenThrow(new IllegalStateException("Story Design template not found"));

        newService().tick();

        assertThat(autopilot.getConsecutiveFailures()).isEqualTo(1);
    }

    @Test
    void status_nextUpListsDesignItemsWithKind() {
        StoryFixture undesigned = undesignedStory(epic("High", Priority.high));
        undesigned.story().setTitle("Checkout");
        task(undesigned, "Waits on the design", WorkItemStatus.backlog, Readiness.READY);
        StoryFixture designed = story(epic("Low", Priority.low));
        Task ready = task(designed, "Ready", WorkItemStatus.backlog, Readiness.READY);

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.nextUp())
                .extracting(
                        AutopilotTaskRef::taskId,
                        AutopilotTaskRef::title,
                        AutopilotTaskRef::runId,
                        AutopilotTaskRef::status,
                        AutopilotTaskRef::storyId,
                        AutopilotTaskRef::epicId,
                        AutopilotTaskRef::kind)
                .containsExactly(
                        tuple(
                                null,
                                "Checkout",
                                null,
                                "design",
                                undesigned.story().getId(),
                                undesigned.story().getEpicId(),
                                "design_story"),
                        tuple(
                                ready.getId(),
                                "Ready",
                                null,
                                "backlog",
                                designed.story().getId(),
                                designed.story().getEpicId(),
                                "task"));
    }

    @Test
    void status_awaitingYouTitlesDesignRunByStory() {
        StoryFixture designing = story(epic("E"));
        designing.story().setTitle("Checkout");
        designInFlight(designing);
        WorkflowRun specGate =
                designRun(WorkflowRunStatus.awaiting_human, designing.story().getId());
        StoryFixture delivering = story(epic("Other"));
        Task parked = task(delivering, "Parked", WorkItemStatus.in_progress, Readiness.READY);
        WorkflowRun taskGate = run(WorkflowRunStatus.awaiting_human, parked.getId());

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.awaitingYou())
                .extracting(
                        AutopilotTaskRef::taskId,
                        AutopilotTaskRef::title,
                        AutopilotTaskRef::runId,
                        AutopilotTaskRef::status,
                        AutopilotTaskRef::storyId,
                        AutopilotTaskRef::epicId,
                        AutopilotTaskRef::kind)
                .containsExactlyInAnyOrder(
                        tuple(
                                null,
                                "Design: Checkout",
                                specGate.getId(),
                                "awaiting_human",
                                designing.story().getId(),
                                designing.story().getEpicId(),
                                "design_story"),
                        tuple(
                                parked.getId(),
                                "Parked",
                                taskGate.getId(),
                                "awaiting_human",
                                delivering.story().getId(),
                                delivering.story().getEpicId(),
                                "task"));
    }

    @Test
    void frontier_cancelledDesignRun_holdsStoryNotRestarted() {
        // A human cancelled it; designing it again would undo that cancel on every tick.
        StoryFixture cancelled = undesignedStory(epic("E"));
        WorkflowRun run = pastDesignRun(cancelled, WorkflowRunStatus.cancelled, Instant.now());

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(storyDesignService, never()).startDesignForAutopilot(any(), any());
        assertThat(published.nextUp()).isEmpty();
        assertThat(published.heldTasks())
                .extracting(AutopilotTaskRef::storyId, AutopilotTaskRef::runId, AutopilotTaskRef::kind)
                .containsExactly(tuple(cancelled.story().getId(), run.getId(), "design_story"));
    }

    @Test
    void frontier_failedDesignRun_holdsStory() {
        // Retrying a broken design every tick would only feed the failure breaker.
        StoryFixture failed = undesignedStory(epic("High", Priority.high));
        pastDesignRun(failed, WorkflowRunStatus.failed, Instant.now());
        Task elsewhere =
                task(story(epic("Low", Priority.low)), "Ready elsewhere", WorkItemStatus.backlog, Readiness.READY);
        // Were the held Story started it would fail, so the breaker assertion below can only pass by
        // the Story never being started.
        when(storyDesignService.startDesignForAutopilot(eq(failed.story().getId()), any()))
                .thenThrow(new IllegalStateException("Story Design template not found"));

        newService().tick();

        verify(storyDesignService, never()).startDesignForAutopilot(any(), any());
        verify(taskService).startForAutopilot(elsewhere.getId(), autopilotId);
        assertThat(autopilot.getConsecutiveFailures()).isZero();
    }

    @Test
    void frontier_deletedFailedDesignRun_designableAgain() {
        StoryFixture released = undesignedStory(epic("E"));
        WorkflowRun failed = pastDesignRun(released, WorkflowRunStatus.failed, Instant.now());
        failed.setDeletedAt(Instant.now());

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(storyDesignService).startDesignForAutopilot(released.story().getId(), autopilotId);
        assertThat(published.heldTasks()).isEmpty();
    }

    @Test
    void frontier_manualDesignAfterFailure_notHeld() {
        // A person designed it again by hand: the newest run is open, so the Story is in design
        // rather than held, and the older failure no longer speaks for it.
        StoryFixture retried = undesignedStory(epic("E"));
        pastDesignRun(retried, WorkflowRunStatus.failed, Instant.now().minus(Duration.ofHours(1)));
        pastDesignRun(retried, WorkflowRunStatus.running, Instant.now());
        designInFlight(retried);

        AutopilotStatusResponse published = tickAndCapturePublished();

        verify(storyDesignService, never()).startDesignForAutopilot(any(), any());
        assertThat(published.heldTasks()).isEmpty();
        assertThat(published.whyIdle()).noneMatch(reason -> reason.startsWith("Story design run"));
    }

    @Test
    void status_heldStoryListedWithReason() {
        StoryFixture held = undesignedStory(epic("E"));
        held.story().setTitle("Checkout");
        WorkflowRun failed = pastDesignRun(held, WorkflowRunStatus.failed, Instant.now());

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.heldTasks())
                .extracting(
                        AutopilotTaskRef::taskId,
                        AutopilotTaskRef::title,
                        AutopilotTaskRef::runId,
                        AutopilotTaskRef::status,
                        AutopilotTaskRef::storyId,
                        AutopilotTaskRef::epicId,
                        AutopilotTaskRef::kind)
                .containsExactly(tuple(
                        null,
                        "Design: Checkout",
                        failed.getId(),
                        "failed",
                        held.story().getId(),
                        held.story().getEpicId(),
                        "design_story"));
        assertThat(status.whyIdle())
                .contains("Story design run " + failed.getId()
                        + " for 'Checkout' failed — design it again from the Story page or delete the run");
    }

    @Test
    void status_heldTaskCarriesItsStorysEpic() {
        StoryFixture delivering = story(epic("E"));
        Task stranded = task(delivering, "Stranded", WorkItemStatus.in_progress, Readiness.READY);
        WorkflowRun cancelled = new WorkflowRun();
        cancelled.setId(UUID.randomUUID());
        cancelled.setStatus(WorkflowRunStatus.cancelled);
        cancelled.setTaskId(stranded.getId());
        when(runRepo.findByTaskIdInOrderByCreatedAtDesc(any())).thenReturn(List.of(cancelled));

        AutopilotStatusResponse status = newService().getStatus();

        assertThat(status.heldTasks())
                .extracting(
                        AutopilotTaskRef::taskId,
                        AutopilotTaskRef::storyId,
                        AutopilotTaskRef::epicId,
                        AutopilotTaskRef::kind)
                .containsExactly(tuple(
                        stranded.getId(),
                        delivering.story().getId(),
                        delivering.story().getEpicId(),
                        "task"));
    }

    // -----------------------------------------------------------------------------------
    // Harness
    // -----------------------------------------------------------------------------------

    /**
     * A one-bean {@link ObjectProvider}, which is how the service is wired when a downstream
     * implementation has supplied an ordering. The zero-bean case — core's own, where the provider
     * falls back to {@link ShufflingTickOrder} — is covered by the Spring context tests that build
     * the real bean graph, since it is exactly the absence of a bean that is under test there.
     */
    private static ObjectProvider<AutopilotTickOrder> providerOf(AutopilotTickOrder order) {
        return new ObjectProvider<>() {
            @Override
            public AutopilotTickOrder getObject() {
                return order;
            }

            @Override
            public AutopilotTickOrder getObject(Object... args) {
                return order;
            }

            @Override
            public AutopilotTickOrder getIfAvailable() {
                return order;
            }

            @Override
            public AutopilotTickOrder getIfUnique() {
                return order;
            }
        };
    }

    private AutopilotService newService() {
        return newService(Duration.ofMinutes(5));
    }

    /**
     * The real single-tenant resolver over the same emulated row, so every test below still selects
     * the Autopilot exactly the way production does. Only the two tick-loop tests substitute a
     * resolver of their own, because core has one row and the loop's isolation is about having
     * several.
     */
    private AutopilotService newService(Duration tickLeaseTtl) {
        return newService(tickLeaseTtl, new SingleTenantAutopilotResolver(autopilotRepo));
    }

    /**
     * The real core binder, for the same reason: every test below runs its pass through the
     * boundary production runs it through. Only the scope-boundary tests substitute one of their
     * own, because core's binds nothing and so cannot show what a binder is for.
     */
    private AutopilotService newService(Duration tickLeaseTtl, AutopilotResolver resolver) {
        return newService(tickLeaseTtl, resolver, new SingleTenantAutopilotScopeBinder());
    }

    /**
     * The real shuffling order, for the same reason as the real resolver and the real binder: every
     * test below runs through the ordering production runs through. Core has one Autopilot and
     * shuffling a one-element list is the identity, so this is deterministic for all but the
     * multi-Autopilot loop tests — which assert on the set they visited rather than the sequence.
     */
    private AutopilotService newService(
            Duration tickLeaseTtl, AutopilotResolver resolver, AutopilotScopeBinder scopeBinder) {
        return newService(tickLeaseTtl, resolver, scopeBinder, new ShufflingTickOrder());
    }

    private AutopilotService newService(
            Duration tickLeaseTtl,
            AutopilotResolver resolver,
            AutopilotScopeBinder scopeBinder,
            AutopilotTickOrder tickOrder) {
        when(autopilotRepo.findAll()).thenReturn(autopilot == null ? List.of() : List.of(autopilot));
        when(autopilotRepo.findById(any())).thenAnswer(invocation -> Optional.ofNullable(autopilot));
        when(autopilotRepo.findEngagedById(any()))
                .thenAnswer(invocation -> Optional.of(autopilot != null && autopilot.isEngaged()));
        when(autopilotRepo.findMaxParallelById(any()))
                .thenAnswer(
                        invocation -> autopilot == null ? Optional.empty() : Optional.of(autopilot.getMaxParallel()));
        when(autopilotRepo.findMaxAwaitingHumanById(any()))
                .thenAnswer(invocation ->
                        autopilot == null ? Optional.empty() : Optional.of(autopilot.getMaxAwaitingHuman()));
        when(autopilotRepo.findConsecutiveFailuresById(any()))
                .thenAnswer(invocation ->
                        autopilot == null ? Optional.empty() : Optional.of(autopilot.getConsecutiveFailures()));
        // The row really does change, so a test can assert on the state the service reads back.
        when(autopilotRepo.insertDefaults(any())).thenAnswer(invocation -> {
            UUID id = invocation.getArgument(0);
            if (id == null) {
                return 0;
            }
            autopilot = new Autopilot();
            autopilot.setId(id);
            autopilot.setCreatedAt(Instant.now());
            return 1;
        });
        when(autopilotRepo.engage(any(), any())).thenAnswer(statement(row -> {
            row.setEngaged(true);
            row.setConsecutiveFailures(0);
            row.setDisengagedReason(null);
            row.setLastTickAt(Instant.now());
        }));
        when(autopilotRepo.disengage(any(), any())).thenAnswer(statement(row -> {
            row.setEngaged(false);
            row.setDisengagedReason(null);
        }));
        when(autopilotRepo.disengageWithReason(any(), any(), any())).thenAnswer(invocation -> {
            if (invocation.getArgument(0) == null || autopilot == null) {
                return 0;
            }
            autopilot.setEngaged(false);
            autopilot.setDisengagedReason(invocation.getArgument(1));
            return 1;
        });
        when(autopilotRepo.setMaxParallel(any(), anyInt(), any())).thenAnswer(invocation -> {
            if (invocation.getArgument(0) == null || autopilot == null) {
                return 0;
            }
            autopilot.setMaxParallel(invocation.getArgument(1));
            return 1;
        });
        when(autopilotRepo.setMaxAwaitingHuman(any(), anyInt(), any())).thenAnswer(invocation -> {
            if (invocation.getArgument(0) == null || autopilot == null) {
                return 0;
            }
            autopilot.setMaxAwaitingHuman(invocation.getArgument(1));
            return 1;
        });
        when(autopilotRepo.addFailures(any(), anyInt(), any())).thenAnswer(invocation -> {
            if (invocation.getArgument(0) == null || autopilot == null) {
                return 0;
            }
            // Note the shape: adds to whatever the row currently holds, never writes back a value
            // the caller read earlier. That is the property AutopilotRepository#addFailures exists
            // for, so emulating it any other way here would let a lost update pass unnoticed.
            autopilot.setConsecutiveFailures(autopilot.getConsecutiveFailures() + (int) invocation.getArgument(1));
            return 1;
        });
        when(autopilotRepo.resetFailures(any(), any())).thenAnswer(statement(row -> row.setConsecutiveFailures(0)));
        when(autopilotRepo.stampTick(any(), any())).thenAnswer(statement(row -> row.setLastTickAt(Instant.now())));
        // The lease conditions, emulated rather than stubbed to a constant: whether a pass may run
        // is the property under test in half a dozen cases below, and a mock that always says yes
        // would make all of them pass for the wrong reason.
        // Instant.now() stands in for clock_timestamp(): the statements take a TTL and read the
        // clock themselves, so there is no caller-supplied time for the emulation to accept either.
        when(autopilotRepo.acquireTickLease(any(), any(), anyInt())).thenAnswer(invocation -> {
            if (invocation.getArgument(0) == null) {
                return 0;
            }
            Instant now = Instant.now();
            if (leaseUntil != null && leaseUntil.isAfter(now)) {
                return 0;
            }
            leaseOwner = invocation.getArgument(1);
            leaseUntil = now.plusSeconds((int) invocation.getArgument(2));
            return 1;
        });
        when(autopilotRepo.renewTickLease(any(), any(), anyInt())).thenAnswer(invocation -> {
            Instant now = Instant.now();
            if (!java.util.Objects.equals(leaseOwner, invocation.getArgument(1))
                    || leaseUntil == null
                    || leaseUntil.isBefore(now)) {
                return 0;
            }
            leaseUntil = now.plusSeconds((int) invocation.getArgument(2));
            return 1;
        });
        when(autopilotRepo.releaseTickLease(any(), any())).thenAnswer(invocation -> {
            if (!java.util.Objects.equals(leaseOwner, invocation.getArgument(1))) {
                return 0;
            }
            leaseOwner = null;
            leaseUntil = null;
            return 1;
        });
        // The null guards are not defensive padding: re-stubbing calls the mock with null
        // arguments, so a test that builds the service twice would otherwise run the answer
        // installed by the first build — and these answers MUTATE the fixture.
        when(runRepo.findByAutopilotIdAndStatusIn(any(), any())).thenAnswer(invocation -> {
            Set<?> statuses = statusesOf(invocation.getArgument(1));
            return live.stream().filter(r -> statuses.contains(r.getStatus())).toList();
        });
        when(runRepo.countByAutopilotIdAndStatusIn(any(), any())).thenAnswer(invocation -> {
            Set<?> statuses = statusesOf(invocation.getArgument(1));
            return live.stream().filter(r -> statuses.contains(r.getStatus())).count();
        });
        // Scope-wide occupancy: the Autopilot's own live runs plus any a person started by hand.
        // manualLive is empty unless a test adds to it, so this equals the old
        // countByAutopilotIdAndStatusIn for every pre-existing case.
        when(slotCounter.occupiedSlots(any(), any())).thenAnswer(invocation -> {
            Set<?> statuses = statusesOf(invocation.getArgument(1));
            return Stream.concat(live.stream(), manualLive.stream())
                    .filter(r -> statuses.contains(r.getStatus()))
                    .count();
        });
        when(runRepo.findByAutopilotIdAndAutopilotSettledAtIsNullAndStatusIn(any(), any()))
                .thenAnswer(invocation -> {
                    Set<?> statuses = statusesOf(invocation.getArgument(1));
                    return settleBatch.stream()
                            .filter(r -> r.getAutopilotSettledAt() == null)
                            .filter(r -> statuses.contains(r.getStatus()))
                            .toList();
                });
        when(candidateSource.candidateEpicIds(any()))
                .thenReturn(epics.stream().map(e -> e.epic.getId()).toList());
        when(taskRepo.findAllById(any())).thenAnswer(invocation -> {
            Iterable<?> ids = invocation.getArgument(0);
            List<Task> found = new ArrayList<>();
            if (ids == null) {
                return found;
            }
            ids.forEach(id -> {
                Task task = tasksById.get(id);
                if (task != null) {
                    found.add(task);
                }
            });
            return found;
        });
        when(taskRepo.findById(any())).thenAnswer(inv -> Optional.ofNullable(tasksById.get(inv.getArgument(0))));
        when(storyRepo.findById(any())).thenAnswer(inv -> Optional.ofNullable(storiesById.get(inv.getArgument(0))));
        when(storyRepo.findAllById(any())).thenAnswer(invocation -> {
            Iterable<?> ids = invocation.getArgument(0);
            List<Story> found = new ArrayList<>();
            if (ids != null) {
                ids.forEach(id -> Optional.ofNullable(storiesById.get(id)).ifPresent(found::add));
            }
            return found;
        });
        when(specService.currentVersions(any())).thenAnswer(invocation -> {
            Collection<?> ids = invocation.getArgument(0);
            Map<UUID, Integer> found = new HashMap<>();
            if (ids != null) {
                ids.forEach(id -> Optional.ofNullable(specVersions.get(id)).ifPresent(v -> found.put((UUID) id, v)));
            }
            return found;
        });
        when(specService.storiesWithOpenDesignRun(any())).thenAnswer(invocation -> {
            Collection<?> ids = invocation.getArgument(0);
            Set<UUID> found = new HashSet<>();
            if (ids != null) {
                ids.stream().filter(openDesignRuns::contains).forEach(id -> found.add((UUID) id));
            }
            return found;
        });
        when(specService.latestDesignRuns(any())).thenAnswer(invocation -> {
            Collection<?> ids = invocation.getArgument(0);
            Map<UUID, WorkflowRun> latest = new HashMap<>();
            if (ids != null) {
                designRunHistory.stream()
                        .filter(run -> ids.contains(run.getStoryId()) && run.getDeletedAt() == null)
                        .forEach(run -> latest.merge(
                                run.getStoryId(),
                                run,
                                (a, b) -> a.getCreatedAt().isAfter(b.getCreatedAt()) ? a : b));
            }
            return latest;
        });
        Map<UUID, String> statuses = new HashMap<>();
        epics.forEach(fixture -> statuses.putAll(fixture.candidates().statusById()));
        for (EpicFixture fixture : epics) {
            when(epicRepo.findById(fixture.epic.getId())).thenReturn(Optional.of(fixture.epic));
            when(readinessAssembler.loadEpicCandidates(fixture.epic.getId())).thenReturn(fixture.candidates());
            when(readinessAssembler.assemble(
                            argThat(c -> c != null && c.candidateIds().contains(fixture.epic.getId())),
                            eq(ReadinessAuthMode.AUTOPILOT),
                            any()))
                    // The readiness map and the edge list are shared across Epics on purpose: the
                    // service merges them anyway, and a superset changes no assertion here.
                    .thenReturn(new EpicReadinessAssembler.Assembly(
                            readiness, List.of(), List.of(), edges, notDesignedReasons, statuses));
        }
        return new AutopilotService(
                autopilotRepo,
                resolver,
                scopeBinder,
                providerOf(tickOrder),
                runRepo,
                epicRepo,
                storyRepo,
                taskRepo,
                prRepo,
                readinessAssembler,
                candidateSource,
                slotCounter,
                taskService,
                storyDesignService,
                specService,
                eventPublisher,
                ownershipEvents::add,
                transactionManager,
                Duration.ofMinutes(15),
                tickLeaseTtl,
                THIS_INSTANCE);
    }

    /** One targeted UPDATE, applied to the fixture — and a no-op for the null call re-stubbing makes. */
    private Answer<Integer> statement(Consumer<Autopilot> change) {
        return invocation -> {
            if (invocation.getArgument(0) == null || autopilot == null) {
                return 0;
            }
            change.accept(autopilot);
            return 1;
        };
    }

    private static Set<?> statusesOf(Object argument) {
        return argument == null ? Set.of() : new HashSet<>((java.util.Collection<?>) argument);
    }

    /** Runs a tick and returns the status it broadcast — the tick's own view of what it did. */
    private AutopilotStatusResponse tickAndCapturePublished() {
        newService().tick();
        org.mockito.ArgumentCaptor<AutopilotStatusResponse> captor =
                org.mockito.ArgumentCaptor.forClass(AutopilotStatusResponse.class);
        verify(eventPublisher).publishAutopilotChanged(eq(autopilotId), captor.capture());
        return captor.getValue();
    }

    private record EpicFixture(Epic epic, List<Story> stories, Map<UUID, List<Task>> tasksByStoryId) {

        EpicReadinessAssembler.EpicCandidates candidates() {
            Set<UUID> candidateIds = new HashSet<>();
            Map<UUID, String> statusById = new HashMap<>();
            List<Task> allTasks = new ArrayList<>();
            candidateIds.add(epic.getId());
            stories.forEach(s -> {
                List<Task> tasks = tasksByStoryId.getOrDefault(s.getId(), List.of());
                candidateIds.add(s.getId());
                statusById.put(s.getId(), RollupCalculator.effectiveStatus(s.getStage(), tasks));
                tasks.forEach(t -> {
                    candidateIds.add(t.getId());
                    statusById.put(t.getId(), t.getStatus().name());
                    allTasks.add(t);
                });
            });
            statusById.put(epic.getId(), RollupCalculator.effectiveStatus(epic.getStage(), allTasks));
            // parentOf is only the assembler's own input, and the assembler is stubbed out.
            return new EpicReadinessAssembler.EpicCandidates(
                    stories, tasksByStoryId, candidateIds, statusById, Map.of());
        }
    }

    private record StoryFixture(Story story, EpicFixture epic) {}

    private EpicFixture epic(String title) {
        return epic(title, Priority.medium);
    }

    private EpicFixture epic(String title, Priority priority) {
        Epic epic = new Epic();
        epic.setId(UUID.randomUUID());
        epic.setTitle(title);
        epic.setPriority(priority);
        epic.setStage(WorkItemStatus.backlog);
        EpicFixture fixture = new EpicFixture(epic, new ArrayList<>(), new LinkedHashMap<>());
        epics.add(fixture);
        return fixture;
    }

    private StoryFixture story(EpicFixture epic) {
        Story story = new Story();
        story.setId(UUID.randomUUID());
        story.setEpicId(epic.epic.getId());
        story.setTitle("Story");
        story.setPriority(Priority.medium);
        story.setStage(WorkItemStatus.backlog);
        epic.stories.add(story);
        epic.tasksByStoryId.put(story.getId(), new ArrayList<>());
        storiesById.put(story.getId(), story);
        specVersions.put(story.getId(), 1);
        return new StoryFixture(story, epic);
    }

    /** A Story whose Epic no candidate source returns, so the sweep reads nothing of it but its edges. */
    private Story storyInAnUnsweptEpic() {
        Story story = new Story();
        story.setId(UUID.randomUUID());
        story.setEpicId(UUID.randomUUID());
        story.setStage(WorkItemStatus.backlog);
        return story;
    }

    /** No approved spec and no design run: a Story the Autopilot designs, whose Tasks cannot start. */
    private StoryFixture undesignedStory(EpicFixture epic) {
        StoryFixture fixture = story(epic);
        specVersions.remove(fixture.story().getId());
        notDesignedReasons.put(fixture.story().getId(), StoryDesignReadiness.NOT_APPROVED);
        return fixture;
    }

    /** A first design in flight: neither designable again nor startable. */
    private void designInFlight(StoryFixture fixture) {
        specVersions.remove(fixture.story().getId());
        openDesignRuns.add(fixture.story().getId());
        notDesignedReasons.put(fixture.story().getId(), StoryDesignReadiness.NOT_APPROVED);
    }

    private void underRevision(StoryFixture fixture) {
        openDesignRuns.add(fixture.story().getId());
        notDesignedReasons.put(fixture.story().getId(), StoryDesignReadiness.UNDER_REVISION);
    }

    private Task task(StoryFixture story, String title, WorkItemStatus status, Readiness readinessValue) {
        Task task = new Task();
        task.setId(UUID.randomUUID());
        task.setStoryId(story.story.getId());
        task.setTitle(title);
        task.setStatus(status);
        story.epic.tasksByStoryId.get(story.story.getId()).add(task);
        tasksById.put(task.getId(), task);
        readiness.put(task.getId(), readinessValue);
        return task;
    }

    /** A live Story Design run belonging to this Autopilot: a {@code story_id} and no {@code task_id}. */
    private WorkflowRun designRun(WorkflowRunStatus status, UUID storyId) {
        WorkflowRun run = run(status, null);
        run.setStoryId(storyId);
        designRunHistory.add(run);
        return run;
    }

    /** A Story Design run in the Story's history only — finished, or a person's, so not this Autopilot's live run. */
    private WorkflowRun pastDesignRun(StoryFixture fixture, WorkflowRunStatus status, Instant createdAt) {
        WorkflowRun run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setStatus(status);
        run.setStoryId(fixture.story().getId());
        ReflectionTestUtils.setField(run, "createdAt", createdAt);
        designRunHistory.add(run);
        return run;
    }

    /** A live run belonging to this Autopilot. */
    private WorkflowRun run(WorkflowRunStatus status, UUID taskId) {
        WorkflowRun run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setStatus(status);
        run.setTaskId(taskId);
        run.setAutopilotId(autopilotId);
        ReflectionTestUtils.setField(run, "createdAt", Instant.now());
        live.add(run);
        return run;
    }

    /**
     * A live run in the Autopilot's scope that a person started by hand — {@code autopilot_id} null,
     * so it never shows up in {@code findByAutopilotIdAndStatusIn}, and only the {@link
     * AutopilotSlotCounter} accounts for it.
     */
    private WorkflowRun manualRun(WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setStatus(status);
        run.setAutopilotId(null);
        ReflectionTestUtils.setField(run, "createdAt", Instant.now());
        manualLive.add(run);
        return run;
    }

    /** A run waiting to be counted by the breaker. */
    private WorkflowRun settling(WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setStatus(status);
        run.setAutopilotId(autopilotId);
        ReflectionTestUtils.setField(run, "createdAt", Instant.now());
        settleBatch.add(run);
        if (status == WorkflowRunStatus.awaiting_retry) {
            live.add(run);
        }
        return run;
    }

    private void blocks(UUID blockingId, BlockableItemType blockingType, UUID blockedId) {
        blocks(blockingId, blockingType, blockedId, BlockableItemType.task);
    }

    private void blocks(
            UUID blockingId, BlockableItemType blockingType, UUID blockedId, BlockableItemType blockedType) {
        WorkItemDependency edge = new WorkItemDependency();
        edge.setId(UUID.randomUUID());
        edge.setBlockingItemType(blockingType);
        edge.setBlockingItemId(blockingId);
        edge.setBlockedItemType(blockedType);
        edge.setBlockedItemId(blockedId);
        edges.add(edge);
    }
}
