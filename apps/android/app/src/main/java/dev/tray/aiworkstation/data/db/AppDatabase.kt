package dev.tray.aiworkstation.data.db

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

/** Offline cache only — the server is authoritative. fetchedAt drives stale indicators. */
@Entity(tableName = "rooms", indices = [Index("projectId")])
data class CachedRoom(@PrimaryKey val id: String, val projectId: String, val title: String, val kind: String, val lastSeq: Long, val unread: Long, val lastText: String?, val fetchedAt: Long)

@Entity(tableName = "messages", indices = [Index(value = ["roomId", "seq"], unique = true)])
data class CachedMessage(@PrimaryKey val id: String, val roomId: String, val seq: Long, val authorKind: String, val authorId: String, val authorName: String, val body: String?, val state: String, val createdAt: String, val connection: String?, val fetchedAt: Long)

@Entity(tableName = "tasks", indices = [Index("projectId")])
data class CachedTask(@PrimaryKey val id: String, val projectId: String, val title: String, val state: String, val priority: String, val assigneeName: String?, val verified: Int, val total: Int, val updatedAt: String, val fetchedAt: Long)

/** Messages composed offline. State: LOCAL_DRAFT → SENDING → (deleted on server confirm) | FAILED. */
@Entity(tableName = "drafts", indices = [Index("roomId")])
data class Draft(@PrimaryKey(autoGenerate = true) val localId: Long = 0, val roomId: String, val body: String, val idempotencyKey: String, val state: String, val createdAt: Long, val error: String? = null)

@Dao
interface CacheDao {
    @Query("SELECT * FROM rooms WHERE projectId = :projectId ORDER BY kind, title") fun rooms(projectId: String): Flow<List<CachedRoom>>
    @Upsert suspend fun upsertRooms(rooms: List<CachedRoom>)
    @Query("DELETE FROM rooms WHERE projectId = :projectId") suspend fun clearRooms(projectId: String)

    @Query("SELECT * FROM messages WHERE roomId = :roomId ORDER BY seq ASC") fun messages(roomId: String): Flow<List<CachedMessage>>
    @Upsert suspend fun upsertMessages(messages: List<CachedMessage>)
    @Query("SELECT MIN(seq) FROM messages WHERE roomId = :roomId") suspend fun minSeq(roomId: String): Long?
    @Query("SELECT MAX(seq) FROM messages WHERE roomId = :roomId") suspend fun maxSeq(roomId: String): Long?
    @Query("DELETE FROM messages WHERE roomId = :roomId") suspend fun clearMessages(roomId: String)

    @Query("SELECT * FROM tasks WHERE projectId = :projectId ORDER BY updatedAt DESC") fun tasks(projectId: String): Flow<List<CachedTask>>
    @Upsert suspend fun upsertTasks(tasks: List<CachedTask>)
    @Query("DELETE FROM tasks WHERE projectId = :projectId") suspend fun clearTasks(projectId: String)

    @Query("SELECT * FROM drafts WHERE roomId = :roomId ORDER BY createdAt") fun drafts(roomId: String): Flow<List<Draft>>
    @Query("SELECT * FROM drafts WHERE state IN ('LOCAL_DRAFT','FAILED') ORDER BY createdAt") suspend fun pendingDrafts(): List<Draft>
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun putDraft(d: Draft): Long
    @Query("UPDATE drafts SET state = :state, error = :error WHERE localId = :id") suspend fun setDraftState(id: Long, state: String, error: String?)
    @Query("DELETE FROM drafts WHERE localId = :id") suspend fun deleteDraft(id: Long)

    @Query("DELETE FROM rooms") suspend fun wipeRooms()
    @Query("DELETE FROM messages") suspend fun wipeMessages()
    @Query("DELETE FROM tasks") suspend fun wipeTasks()
    @Query("DELETE FROM drafts") suspend fun wipeDrafts()
}

@Database(entities = [CachedRoom::class, CachedMessage::class, CachedTask::class, Draft::class], version = 1, exportSchema = true)
abstract class AppDatabase : RoomDatabase() {
    abstract fun cache(): CacheDao

    companion object {
        fun create(context: Context): AppDatabase = Room.databaseBuilder(context, AppDatabase::class.java, "aiw-cache.db").fallbackToDestructiveMigration(dropAllTables = true).build()
    }
}
