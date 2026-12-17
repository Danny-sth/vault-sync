package com.vaultsync.mcp;

import com.vaultsync.model.SyncMessage;
import com.vaultsync.service.FileStorageService;
import com.vaultsync.service.SyncService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.Base64;
import java.util.List;

/**
 * Zero-knowledge blob access for the MCP layer.
 *
 * The vault is end-to-end encrypted: clients store opaque ciphertext blobs and the server
 * never holds the key. These methods let a key-holding MCP client list and fetch the raw
 * blobs (as base64) and decrypt them locally — the server performs no decryption, no
 * content read, and no plaintext search. This is the read side; writes still go through the
 * existing sync upload path.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class VaultBlobService {

    private final FileStorageService fileStorageService;
    private final SyncService syncService;

    /**
     * Fetch the raw ciphertext blob for a path, base64-encoded.
     *
     * @param path relative vault path
     * @return base64 of the on-disk bytes (opaque to the server)
     * @throws java.nio.file.NoSuchFileException if the path does not exist
     * @throws IOException                       if the file cannot be read
     */
    public String getBlobBase64(String path) throws IOException {
        byte[] bytes = fileStorageService.loadBytes(path);
        log.debug("MCP blob fetched: {} ({} bytes)", path, bytes.length);
        return Base64.getEncoder().encodeToString(bytes);
    }

    /** The writer's version stamp of a path, or null where the stored content carries none. */
    public Stamp stampOf(String path) {
        var info = fileStorageService.getFileInfo(path);
        if (info == null || info.getStampVersion() == null || info.getStampMac() == null) return null;
        return new Stamp(info.getStampVersion(), info.getStampMac());
    }

    /** See FileRecord#stampVersion. */
    public record Stamp(long version, String mac) {
    }

    /**
     * Store an encrypted blob (base64) at a path and broadcast the change, exactly like a
     * device upload. The server stays zero-knowledge — it never decrypts; the caller (e.g.
     * duq) must encrypt with the vault key before sending. Returns the assigned seq.
     */
    public long putBlobBase64(String path, String base64, String deviceId) throws IOException {
        return putBlobBase64(path, base64, deviceId, 0, null);
    }

    /** Raised when a stamped write carries a version not above the stored one. */
    public static class StaleVersionException extends RuntimeException {
        public StaleVersionException(long current) {
            super("stale version " + current);
        }
    }

    /**
     * @param version    the writer's version stamp for this content (0: none) and
     * @param versionMac its MAC; see FileRecord#stampVersion. A stamped write must carry a
     *                   version above the stored one, so the writer learns the current
     *                   version from the refusal instead of writing a stamp devices reject.
     */
    public long putBlobBase64(String path, String base64, String deviceId, long version, String versionMac) throws IOException {
        byte[] bytes = Base64.getDecoder().decode(base64);
        var current = fileStorageService.getFileInfo(path);
        if (version > 0 && current != null && current.getStampVersion() != null && version <= current.getStampVersion()) {
            throw new StaleVersionException(current.getStampVersion());
        }
        long seq = syncService.nextSeq();
        var record = fileStorageService.stamp(
                fileStorageService.storeBytes(path, bytes, null, deviceId, seq, System.currentTimeMillis()), version, versionMac);
        syncService.clearTombstone(path);
        syncService.broadcastFileChange(SyncMessage.FileChanged.builder()
                .path(path).hash(record.getHash()).mtime(record.getMtime())
                .size(record.getSize()).seq(seq).deviceId(deviceId)
                .version(record.getStampVersion()).versionMac(record.getStampMac()).build());
        log.info("MCP blob stored: {} ({} bytes, seq={})", path, bytes.length, seq);
        return seq;
    }

    /** Delete a blob and broadcast the deletion (tombstone), like a device delete. */
    public long deleteBlob(String path, String deviceId, String proof, String hash) {
        SyncMessage.FileDeleted msg = syncService.processFileDelete(path, deviceId, proof, hash);
        syncService.broadcastFileDelete(msg);
        log.info("MCP blob deleted: {} (seq={})", path, msg.getSeq());
        return msg.getSeq();
    }

    /**
     * List every blob with its sync metadata (path, blob hash, size, mtime, seq). Returns
     * metadata only — no content is read or decrypted.
     */
    public List<BlobInfo> listBlobs() {
        SyncMessage.SyncResponse state = syncService.getFullState();
        return state.getFiles().stream()
                .map(f -> new BlobInfo(f.getPath(), f.getHash(), f.getSize(), f.getMtime(), f.getSeq()))
                .toList();
    }

    /**
     * Blob metadata. {@code hash} is SHA-256 of the on-disk (ciphertext) bytes — the same
     * value the sync protocol uses for optimistic concurrency.
     */
    public record BlobInfo(String path, String hash, long size, long mtime, long seq) {
    }
}
