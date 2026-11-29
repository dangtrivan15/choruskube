package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.util.ReflectionTestUtils;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

/**
 * Unit tests for UploadService using a mocked S3Client.
 */
@ExtendWith(MockitoExtension.class)
class UploadServiceTest {

    @Mock
    private S3Client s3Client;

    @Mock
    private StoragePrefixResolver storagePrefixResolver;

    @Mock
    private WorkflowRunRepository runRepo;

    private final ObjectMapper objectMapper = new ObjectMapper();
    private UploadService uploadService;

    @BeforeEach
    void setUp() {
        uploadService = new UploadService(s3Client, objectMapper, storagePrefixResolver, runRepo);
        ReflectionTestUtils.setField(uploadService, "bucket", "choruskube-test");
    }

    // ----------------------------
    // uploadTempFiles
    // ----------------------------

    @Test
    void uploadTempFiles_createsObjectAtCorrectPathPrefix() throws Exception {
        MockMultipartFile file = new MockMultipartFile("files", "report.pdf", "application/pdf", "content".getBytes());

        String result = uploadService.uploadTempFiles("my-org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));

        String objectKey = captor.getValue().key();
        assertThat(objectKey).startsWith("my-org/staging/");
        assertThat(objectKey).endsWith("/report.pdf");
        // The staging UUID segment is a valid UUID
        String[] parts = objectKey.split("/");
        assertThat(parts).hasSize(4); // [my-org, staging, uuid, report.pdf]
        assertThatCode(() -> UUID.fromString(parts[2])).doesNotThrowAnyException();
    }

    @Test
    void uploadTempFiles_returnsJsonWithFilenameToObjectKeyMapping() throws Exception {
        MockMultipartFile file = new MockMultipartFile("files", "data.csv", "text/csv", "a,b,c".getBytes());

        String result = uploadService.uploadTempFiles("acme", List.of(file));

        JsonNode json = objectMapper.readTree(result);
        assertThat(json.has("data.csv")).isTrue();
        assertThat(json.get("data.csv").asText()).startsWith("acme/staging/");
        assertThat(json.get("data.csv").asText()).endsWith("/data.csv");
    }

    @Test
    void uploadTempFiles_emptyFileList_returnsEmptyJson() throws Exception {
        String result = uploadService.uploadTempFiles("acme", List.of());

        assertThat(result).isEqualTo("{}");
        verify(s3Client, never()).putObject(any(PutObjectRequest.class), any(RequestBody.class));
    }

    @Test
    void uploadTempFiles_multipleFiles_allUseTheSameStagingId() throws Exception {
        MockMultipartFile file1 = new MockMultipartFile("files", "a.txt", "text/plain", "a".getBytes());
        MockMultipartFile file2 = new MockMultipartFile("files", "b.txt", "text/plain", "b".getBytes());

        uploadService.uploadTempFiles("org", List.of(file1, file2));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client, times(2)).putObject(captor.capture(), any(RequestBody.class));

        List<PutObjectRequest> all = captor.getAllValues();
        String stagingId1 = all.get(0).key().split("/")[2];
        String stagingId2 = all.get(1).key().split("/")[2];
        assertThat(stagingId1).isEqualTo(stagingId2);
    }

    // ----------------------------
    // uploadGateFiles
    // ----------------------------

    @Test
    void uploadGateFiles_createsObjectUnderExpectedPath() throws Exception {
        UUID runId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();
        MockMultipartFile file = new MockMultipartFile("files", "photo.png", "image/png", new byte[] {1, 2, 3});

        String result = uploadService.uploadGateFiles("acme", runId, nodeExecId, List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));

        String expected = "acme/runs/" + runId + "/gate-attachments/" + nodeExecId + "/photo.png";
        assertThat(captor.getValue().key()).isEqualTo(expected);
    }

    @Test
    void uploadGateFiles_returnsJsonWithFilenameToObjectKeyMapping() throws Exception {
        UUID runId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();
        MockMultipartFile file = new MockMultipartFile("files", "notes.txt", "text/plain", "notes".getBytes());

        String result = uploadService.uploadGateFiles("acme", runId, nodeExecId, List.of(file));

        JsonNode json = objectMapper.readTree(result);
        assertThat(json.has("notes.txt")).isTrue();
        assertThat(json.get("notes.txt").asText())
                .isEqualTo("acme/runs/" + runId + "/gate-attachments/" + nodeExecId + "/notes.txt");
    }

    @Test
    void uploadGateFiles_nameWithDoubleDot_returnsRefsTheRunsContainmentRuleAccepts() throws Exception {
        UUID runId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();
        when(storagePrefixResolver.storagePrefixForRun(runId)).thenReturn("acme");
        MockMultipartFile file = new MockMultipartFile("files", "spec..v2...md", "text/plain", "x".getBytes());

        String refs = uploadService.uploadGateFiles("acme", runId, nodeExecId, List.of(file));

        assertThat(objectMapper.readTree(refs).get("spec.v2.md").asText())
                .isEqualTo("acme/runs/" + runId + "/gate-attachments/" + nodeExecId + "/spec.v2.md");
        new RunStorageScope(storagePrefixResolver, objectMapper).requireContainedRefs(runId, refs);
    }

    @Test
    void uploadGateFiles_emptyFileList_returnsEmptyJson() throws Exception {
        String result = uploadService.uploadGateFiles("acme", UUID.randomUUID(), UUID.randomUUID(), List.of());

        assertThat(result).isEqualTo("{}");
        verify(s3Client, never()).putObject(any(PutObjectRequest.class), any(RequestBody.class));
    }

    // ----------------------------
    // stageTexts
    // ----------------------------

    @Test
    void stageTexts_putsEachTextUnderTheCurrentOrgsStagingPrefix() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        Map<String, String> texts = new LinkedHashMap<>();
        texts.put("story_spec.md", "# Spec");
        texts.put("prior_review_v1.md", "Reasoning");

        String result = uploadService.stageTexts(texts);

        ArgumentCaptor<PutObjectRequest> puts = ArgumentCaptor.forClass(PutObjectRequest.class);
        ArgumentCaptor<RequestBody> bodies = ArgumentCaptor.forClass(RequestBody.class);
        verify(s3Client, times(2)).putObject(puts.capture(), bodies.capture());
        String stagingId = puts.getAllValues().get(0).key().split("/")[2];
        assertThatCode(() -> UUID.fromString(stagingId)).doesNotThrowAnyException();
        assertThat(puts.getAllValues())
                .extracting(PutObjectRequest::key)
                .containsExactly(
                        "acme/staging/" + stagingId + "/story_spec.md",
                        "acme/staging/" + stagingId + "/prior_review_v1.md");
        assertThat(puts.getAllValues())
                .extracting(PutObjectRequest::contentType)
                .containsOnly("text/markdown");
        assertThat(new String(
                        bodies.getAllValues()
                                .get(0)
                                .contentStreamProvider()
                                .newStream()
                                .readAllBytes(),
                        StandardCharsets.UTF_8))
                .isEqualTo("# Spec");
        JsonNode refs = objectMapper.readTree(result);
        assertThat(refs.get("story_spec.md").asText()).isEqualTo("acme/staging/" + stagingId + "/story_spec.md");
        assertThat(refs.get("prior_review_v1.md").asText())
                .isEqualTo("acme/staging/" + stagingId + "/prior_review_v1.md");
    }

    @Test
    void stageTexts_returnsRefsThatCopyStagingToRunMovesIntoTheRun() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        UUID runId = UUID.randomUUID();

        String staged = uploadService.stageTexts(Map.of("story_spec.md", "# Spec"));
        Map<String, String> admitted = uploadService.admitStagingRefs(staged);
        String moved = uploadService.copyStagingToRun("acme", runId, admitted);

        assertThat(objectMapper.readTree(moved).get("story_spec.md").asText())
                .isEqualTo("acme/runs/" + runId + "/inputs/story_spec.md");
    }

    @Test
    void stageTexts_empty_returnsEmptyRefsWithoutTouchingStorage() {
        String result = uploadService.stageTexts(Map.of());

        assertThat(result).isEqualTo("{}");
        verifyNoInteractions(s3Client, storagePrefixResolver);
    }

    // ----------------------------
    // copyStagingToRun
    // ----------------------------

    @Test
    void copyStagingToRun_movesEachStagedObjectIntoRunPrefix() throws Exception {
        UUID runId = UUID.randomUUID();
        String stagingId = UUID.randomUUID().toString();
        Map<String, String> stagingRefs = new LinkedHashMap<>();
        stagingRefs.put("a.txt", "acme/staging/" + stagingId + "/a.txt");
        stagingRefs.put("b.png", "acme/staging/" + stagingId + "/b.png");

        String result = uploadService.copyStagingToRun("acme", runId, stagingRefs);

        // Two copies happened, into the run-scoped prefix
        ArgumentCaptor<CopyObjectRequest> copyCaptor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3Client, times(2)).copyObject(copyCaptor.capture());
        List<String> destKeys = copyCaptor.getAllValues().stream()
                .map(CopyObjectRequest::destinationKey)
                .toList();
        assertThat(destKeys)
                .containsExactlyInAnyOrder(
                        "acme/runs/" + runId + "/inputs/a.txt", "acme/runs/" + runId + "/inputs/b.png");

        // Each staging object was deleted afterward
        ArgumentCaptor<DeleteObjectRequest> rmCaptor = ArgumentCaptor.forClass(DeleteObjectRequest.class);
        verify(s3Client, times(2)).deleteObject(rmCaptor.capture());
        List<String> removed =
                rmCaptor.getAllValues().stream().map(DeleteObjectRequest::key).toList();
        assertThat(removed)
                .containsExactlyInAnyOrder(
                        "acme/staging/" + stagingId + "/a.txt", "acme/staging/" + stagingId + "/b.png");

        // Returned JSON points at the new keys (filenames preserved)
        JsonNode rewritten = objectMapper.readTree(result);
        assertThat(rewritten.get("a.txt").asText()).isEqualTo("acme/runs/" + runId + "/inputs/a.txt");
        assertThat(rewritten.get("b.png").asText()).isEqualTo("acme/runs/" + runId + "/inputs/b.png");
    }

    @Test
    void copyStagingToRun_emptyRefs_isNoop() throws Exception {
        String result = uploadService.copyStagingToRun("acme", UUID.randomUUID(), Map.of());

        assertThat(result).isEqualTo("{}");
        verify(s3Client, never()).copyObject(any(CopyObjectRequest.class));
        verify(s3Client, never()).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void copyStagingToRun_copyFailureMidway_doesNotDeleteAnyStagingObject() throws Exception {
        // First copy succeeds, second copy throws — we want zero deletes so the
        // caller can safely retry from the still-intact staging objects.
        UUID runId = UUID.randomUUID();
        String stagingId = UUID.randomUUID().toString();
        Map<String, String> stagingRefs = new LinkedHashMap<>();
        stagingRefs.put("a.txt", "acme/staging/" + stagingId + "/a.txt");
        stagingRefs.put("b.png", "acme/staging/" + stagingId + "/b.png");

        when(s3Client.copyObject(any(CopyObjectRequest.class)))
                .thenReturn(null) // first succeeds
                .thenThrow(new RuntimeException("object store down")); // second fails

        assertThatThrownBy(() -> uploadService.copyStagingToRun("acme", runId, stagingRefs))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("object store down");

        // Critically, no deleteObject was issued — staging is still intact for retry.
        verify(s3Client, never()).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void copyStagingToRun_deleteFailure_isLoggedAndIgnored() throws Exception {
        // A delete failure after a successful copy must NOT fail the move — the
        // run-scoped copy already exists and is what the agent reads.
        UUID runId = UUID.randomUUID();
        String stagingId = UUID.randomUUID().toString();
        Map<String, String> stagingRefs = Map.of("a.txt", "acme/staging/" + stagingId + "/a.txt");

        doThrow(new RuntimeException("delete failed")).when(s3Client).deleteObject(any(DeleteObjectRequest.class));

        String result = uploadService.copyStagingToRun("acme", runId, stagingRefs);

        // Move still reports success and returns the rewritten ref
        JsonNode rewritten = objectMapper.readTree(result);
        assertThat(rewritten.get("a.txt").asText()).isEqualTo("acme/runs/" + runId + "/inputs/a.txt");
    }

    // ----------------------------
    // admitStagingRefs
    // ----------------------------

    @Test
    void admitStagingRefs_honestRefsFromUploadTempFiles_admittedUnchangedAndInOrder() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        MockMultipartFile a = new MockMultipartFile("files", "a.txt", "text/plain", "a".getBytes());
        MockMultipartFile b = new MockMultipartFile("files", "b.txt", "text/plain", "b".getBytes());
        String refsJson = uploadService.uploadTempFiles("acme", List.of(a, b));
        JsonNode built = objectMapper.readTree(refsJson);

        Map<String, String> admitted = uploadService.admitStagingRefs(refsJson);

        assertThat(admitted.keySet()).containsExactly("a.txt", "b.txt");
        assertThat(admitted.get("a.txt")).isEqualTo(built.get("a.txt").asText());
        assertThat(admitted.get("b.txt")).isEqualTo(built.get("b.txt").asText());
    }

    @Test
    void admitStagingRefs_honestRefsFromStageTexts_admittedUnchangedAndInOrder() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        Map<String, String> texts = new LinkedHashMap<>();
        texts.put("a.txt", "A");
        texts.put("b.txt", "B");
        String refsJson = uploadService.stageTexts(texts);
        JsonNode built = objectMapper.readTree(refsJson);

        Map<String, String> admitted = uploadService.admitStagingRefs(refsJson);

        assertThat(admitted.keySet()).containsExactly("a.txt", "b.txt");
        assertThat(admitted.get("a.txt")).isEqualTo(built.get("a.txt").asText());
        assertThat(admitted.get("b.txt")).isEqualTo(built.get("b.txt").asText());
    }

    @Test
    void admitStagingRefs_nullBlankOrEmptyObject_returnsEmptyMapWithoutResolvingPrefix() {
        assertThat(uploadService.admitStagingRefs(null)).isEmpty();
        assertThat(uploadService.admitStagingRefs("")).isEmpty();
        assertThat(uploadService.admitStagingRefs("   ")).isEmpty();
        assertThat(uploadService.admitStagingRefs("{}")).isEmpty();

        verifyNoInteractions(storagePrefixResolver);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "not json",
                "[]",
                "\"just a string\"",
                "{\"a.txt\": 1}",
                "{\"a.txt\": null}",
                "{\"a.txt\": {\"nested\": \"x\"}}"
            })
    void admitStagingRefs_malformedValue_refusedWithFixedMessageAndNoS3Interaction(String refsJson) {
        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @ParameterizedTest
    @ValueSource(strings = {"other/staging/x/a.txt", "acme-api/staging/x/a.txt"})
    void admitStagingRefs_keyOutsideCallersStagingArea_refused(String foreignKey) throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson = objectMapper.writeValueAsString(Map.of("a.txt", foreignKey));

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @Test
    void admitStagingRefs_keyInTheCallersOwnRunTree_refused() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson =
                objectMapper.writeValueAsString(Map.of("a.txt", "acme/runs/" + UUID.randomUUID() + "/inputs/a.txt"));

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "acme/staging/../other/staging/x/a.txt",
                "acme/staging/x/..",
            })
    void admitStagingRefs_keyWithDoubleDotAnywhere_refused(String keyWithDotDot) throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson = objectMapper.writeValueAsString(Map.of("a.txt", keyWithDotDot));

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @Test
    void admitStagingRefs_bareStagingSegmentWithNothingBelow_refused() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson = objectMapper.writeValueAsString(Map.of("a.txt", "acme/staging/"));

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", ".", "..", "a/b.txt", "a\\b.txt", "a..b", "it's.txt", "a\"b", "é.txt"})
    void admitStagingRefs_nonPlainName_refused(String name) throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String key = "acme/staging/" + UUID.randomUUID() + "/x.txt";
        String refsJson = objectMapper.writeValueAsString(Map.of(name, key));

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @Test
    void admitStagingRefs_oneHonestAndOneForeignRef_refusedAsAWhole() throws Exception {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        Map<String, String> refs = new LinkedHashMap<>();
        refs.put("honest.txt", "acme/staging/s1/honest.txt");
        refs.put("foreign.txt", "other/staging/s2/foreign.txt");
        String refsJson = objectMapper.writeValueAsString(refs);

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @Test
    void admitStagingRefs_repeatedName_ownThenForeign_refused() {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson = "{\"a.txt\":\"acme/staging/s1/a.txt\",\"a.txt\":\"other/staging/s2/a.txt\"}";

        assertThatThrownBy(() -> uploadService.admitStagingRefs(refsJson))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(UploadService.INPUT_REFS_REFUSED);
        verifyNoInteractions(s3Client);
    }

    @Test
    void admitStagingRefs_repeatedName_foreignThenOwn_admitsOnlyTheOwnKey() {
        when(storagePrefixResolver.currentStoragePrefix()).thenReturn("acme");
        String refsJson = "{\"a.txt\":\"other/staging/s2/a.txt\",\"a.txt\":\"acme/staging/s1/a.txt\"}";

        Map<String, String> admitted = uploadService.admitStagingRefs(refsJson);

        assertThat(admitted).containsExactly(Map.entry("a.txt", "acme/staging/s1/a.txt"));
        verifyNoInteractions(s3Client);
    }

    // ----------------------------
    // Filename sanitisation
    // ----------------------------

    @Test
    void sanitise_pathTraversalAttempt_stripsDirectoryPart() throws Exception {
        // "../file.txt" → only "file.txt" is kept (the directory prefix is stripped)
        MockMultipartFile file = new MockMultipartFile("files", "../file.txt", "text/plain", "x".getBytes());

        uploadService.uploadTempFiles("org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));
        String key = captor.getValue().key();
        // The stored filename should be "file.txt" (not "../file.txt")
        assertThat(key).endsWith("/file.txt");
        assertThat(key).doesNotContain("..");
    }

    @Test
    void sanitise_unicodeCharacters_replacedWithUnderscore() throws Exception {
        // Filename with non-ASCII characters: "résumé.pdf"
        // é is outside [a-zA-Z0-9._-] so each é becomes _
        MockMultipartFile file = new MockMultipartFile("files", "résumé.pdf", "application/pdf", "x".getBytes());

        uploadService.uploadTempFiles("org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));
        String key = captor.getValue().key();
        // "résumé.pdf" → "r_sum_.pdf" (each é replaced with _)
        assertThat(key).endsWith("/r_sum_.pdf");
        // The stored key must not contain non-ASCII characters
        assertThat(key).matches("[\\x00-\\x7F]*");
    }

    @Test
    void sanitise_nullOriginalFilename_usesDefaultName() throws Exception {
        MockMultipartFile file = new MockMultipartFile("files", null, "application/octet-stream", "x".getBytes());

        uploadService.uploadTempFiles("org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));
        String key = captor.getValue().key();
        assertThat(key).endsWith("/file");
    }

    @Test
    void sanitise_spacesAndSpecialChars_replacedWithUnderscore() throws Exception {
        MockMultipartFile file = new MockMultipartFile("files", "my file (1).txt", "text/plain", "x".getBytes());

        uploadService.uploadTempFiles("org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));
        String key = captor.getValue().key();
        assertThat(key).endsWith("/my_file__1_.txt");
    }

    @Test
    void sanitise_safeFilename_leftUnchanged() throws Exception {
        MockMultipartFile file = new MockMultipartFile("files", "my-file_v1.0.txt", "text/plain", "x".getBytes());

        uploadService.uploadTempFiles("org", List.of(file));

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client).putObject(captor.capture(), any(RequestBody.class));
        String key = captor.getValue().key();
        assertThat(key).endsWith("/my-file_v1.0.txt");
    }

    @Test
    void sanitise_nullOutput_agreesWithThePlainNameRule() {
        assertThat(UploadService.isPlainFileName(UploadService.sanitiseFilename(null)))
                .isTrue();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                ".",
                "..",
                "...",
                "../../etc/passwd",
                "C:\\x\\y.txt",
                "a..b",
                "résumé.pdf",
                "my file (1).txt",
                ".hidden"
            })
    void sanitise_everyOutput_agreesWithThePlainNameRule(String original) {
        assertThat(UploadService.isPlainFileName(UploadService.sanitiseFilename(original)))
                .isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {".", "..", "..."})
    void sanitise_dotsOnly_yieldsTheFilePlaceholder(String dotsOnly) {
        assertThat(UploadService.sanitiseFilename(dotsOnly)).isEqualTo("file");
    }

    // ----------------------------
    // Round trip: every name the server writes itself is plain
    // ----------------------------

    @ParameterizedTest
    @ValueSource(
            strings = {
                StorySpecLifecycleService.SPEC_FILE,
                StorySpecLifecycleService.REVIEW_FILE,
                StorySpecLifecycleService.GUIDANCE_FILE,
                GateFinalizeService.GUIDANCE_FILE,
                StoryConflictRecorder.REPORT_FILE,
                StoryDesignService.SPEC_INPUT
            })
    void serverWrittenConstant_isPlain(String name) {
        assertThat(UploadService.isPlainFileName(name)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "../../etc/passwd",
                "C:\\x\\y.txt",
                "my file (1).txt",
                "résumé.pdf",
                "spec..v2...md",
                "a/b.txt",
                ""
            })
    void uploadGateFiles_returnedRefsKey_isPlain(String hostileOriginal) throws Exception {
        UUID runId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();
        MockMultipartFile file = new MockMultipartFile("files", hostileOriginal, "text/plain", "x".getBytes());

        String refs = uploadService.uploadGateFiles("acme", runId, nodeExecId, List.of(file));

        Iterator<String> names = objectMapper.readTree(refs).fieldNames();
        assertThat(names.hasNext()).isTrue();
        while (names.hasNext()) {
            assertThat(UploadService.isPlainFileName(names.next())).isTrue();
        }
    }

    // ----------------------------
    // overwriteRunInput
    // ----------------------------

    @Test
    void overwriteRunInput_putsTheContentAtTheRunsExistingKey() throws Exception {
        UUID runId = UUID.randomUUID();
        String key = "org/runs/" + runId + "/inputs/story_spec.md";
        stubRunInputs(runId, "{\"story_spec.md\":\"" + key + "\",\"notes.md\":\"org/other\"}");

        uploadService.overwriteRunInput(runId, "story_spec.md", "# Spec v2");

        ArgumentCaptor<PutObjectRequest> put = ArgumentCaptor.forClass(PutObjectRequest.class);
        ArgumentCaptor<RequestBody> body = ArgumentCaptor.forClass(RequestBody.class);
        verify(s3Client).putObject(put.capture(), body.capture());
        assertThat(put.getValue().bucket()).isEqualTo("choruskube-test");
        assertThat(put.getValue().key()).isEqualTo(key);
        assertThat(new String(
                        body.getValue().contentStreamProvider().newStream().readAllBytes(), StandardCharsets.UTF_8))
                .isEqualTo("# Spec v2");
    }

    @Test
    void overwriteRunInput_runWithoutThatInput_throwsIllegalState() {
        UUID runId = UUID.randomUUID();
        stubRunInputs(runId, "{\"notes.md\":\"org/other\"}");

        assertThatThrownBy(() -> uploadService.overwriteRunInput(runId, "story_spec.md", "# Spec v2"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(runId.toString())
                .hasMessageContaining("story_spec.md");
        verify(s3Client, never()).putObject(any(PutObjectRequest.class), any(RequestBody.class));
    }

    private void stubRunInputs(UUID runId, String inputArtifactRefs) {
        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setInputArtifactRefs(inputArtifactRefs);
        when(runRepo.findById(runId)).thenReturn(Optional.of(run));
    }

    // ----------------------------
    // discardStaged
    // ----------------------------

    @Test
    void discardStaged_deletesEveryStagedKey_evenAfterOneDeleteFails() {
        when(s3Client.deleteObject(any(DeleteObjectRequest.class)))
                .thenThrow(new RuntimeException("storage unavailable"))
                .thenReturn(null);

        uploadService.discardStaged("{\"story_spec.md\":\"org/staging/s1/story_spec.md\","
                + "\"prior_review_v1.md\":\"org/staging/s1/prior_review_v1.md\"}");

        ArgumentCaptor<DeleteObjectRequest> deletes = ArgumentCaptor.forClass(DeleteObjectRequest.class);
        verify(s3Client, times(2)).deleteObject(deletes.capture());
        assertThat(deletes.getAllValues())
                .extracting(DeleteObjectRequest::key)
                .containsExactlyInAnyOrder("org/staging/s1/story_spec.md", "org/staging/s1/prior_review_v1.md");
    }

    @Test
    void discardStaged_nothingStagedOrUnreadable_deletesNothingAndNeverThrows() {
        uploadService.discardStaged(null);
        uploadService.discardStaged("{}");
        uploadService.discardStaged("not json");

        verify(s3Client, never()).deleteObject(any(DeleteObjectRequest.class));
    }
}
