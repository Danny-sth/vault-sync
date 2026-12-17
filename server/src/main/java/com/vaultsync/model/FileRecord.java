package com.vaultsync.model;

import jakarta.persistence.*;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "files")
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class FileRecord {

    @Id
    @Column(length = 4096) // encrypted per-component paths are long; 1024 overflowed on deep trees
    private String path;

    @Column(length = 64)
    private String hash;

    private long mtime;

    private long size;

    private long seq;

    @Column(length = 64)
    private String lastModifiedBy;

    /**
     * Version stamp set by the key holder that wrote this content: a number that only grows
     * for a path, and a MAC over (path, hash, version) made with the vault key. The server
     * cannot make one; it stores and relays it. A device refuses content whose stamp is
     * missing or older than what it has already seen, so the server cannot hand an old
     * version of a file back as the current one. Null for content written without a stamp.
     */
    private Long stampVersion;

    @Column(length = 64)
    private String stampMac;

    @Column(name = "created_at")
    private long createdAt;

    @Column(name = "updated_at")
    private long updatedAt;

    @PrePersist
    public void prePersist() {
        long now = System.currentTimeMillis();
        if (createdAt == 0) createdAt = now;
        updatedAt = now;
    }

    @PreUpdate
    public void preUpdate() {
        updatedAt = System.currentTimeMillis();
    }
}
