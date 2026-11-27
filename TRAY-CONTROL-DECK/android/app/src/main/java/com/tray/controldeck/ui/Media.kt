package com.tray.controldeck.ui

import android.content.Context
import android.os.Build
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BrokenImage
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.ImageLoader
import coil.compose.AsyncImage
import coil.decode.GifDecoder
import coil.decode.ImageDecoderDecoder
import coil.decode.SvgDecoder
import com.tray.controldeck.protocol.Tile
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

val LocalImageLoader = staticCompositionLocalOf<ImageLoader> { error("no image loader") }

fun buildImageLoader(ctx: Context, http: () -> okhttp3.OkHttpClient?): ImageLoader = ImageLoader.Builder(ctx)
    .components {
        if (Build.VERSION.SDK_INT >= 28) add(ImageDecoderDecoder.Factory()) else add(GifDecoder.Factory())
        add(SvgDecoder.Factory())
    }
    .okHttpClient { http() ?: okhttp3.OkHttpClient() }
    .crossfade(true)
    .build()

/** Limits simultaneous hardware decoders; extra video tiles show a still poster instead (spec §08.2). */
object VideoBudget {
    const val MAX = 2
    private val active = AtomicInteger(0)
    fun acquire(): Boolean { while (true) { val n = active.get(); if (n >= MAX) return false; if (active.compareAndSet(n, n + 1)) return true } }
    fun release() { active.decrementAndGet() }
}

@OptIn(UnstableApi::class)
@Composable
fun BoxScope.VideoTile(tile: Tile, env: TileEnv, accent: Color) {
    val m = tile.media ?: return
    val path = m.assetHash?.let { env.assetPath(it) }
    val poster = m.posterHash?.let { env.assetPath(it) }
    var error by remember { mutableStateOf<String?>(null) }
    var playOnce by remember { mutableStateOf(false) }
    var fullscreen by remember { mutableStateOf(false) }
    val autoplay = m.mode == "tileLoop" || playOnce
    if (path == null) { Text("영상 동기화 필요", Modifier.align(Alignment.Center), color = env.tokens.textDim, fontSize = 12.sp); return }
    if (error != null) {
        Column(Modifier.align(Alignment.Center).padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (poster != null) AsyncImage(File(poster), null, modifier = Modifier.weight(1f, false), imageLoader = LocalImageLoader.current)
            Icon(Icons.Filled.BrokenImage, null, tint = env.tokens.warning)
            Text(error!!, color = env.tokens.warning, fontSize = 11.sp, textAlign = TextAlign.Center)
        }
        return
    }
    if (env.visible && autoplay) {
        InlinePlayer(path, muted = m.muted, loop = m.loop && !playOnce, onEnded = { playOnce = false }, onError = { error = it })
    } else {
        Box(Modifier.fillMaxSize().clickable { if (m.mode == "player") fullscreen = true else playOnce = true }) {
            if (poster != null) AsyncImage(File(poster), null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop, imageLoader = LocalImageLoader.current)
            Icon(Icons.Filled.PlayCircle, "재생", Modifier.align(Alignment.Center).size(44.dp), tint = accent)
            Text(tile.label, Modifier.align(Alignment.BottomStart).padding(8.dp), color = Color.White, fontSize = 12.sp)
        }
    }
    if (fullscreen) FullscreenPlayer(path) { fullscreen = false }
}

@OptIn(UnstableApi::class)
@Composable
private fun InlinePlayer(path: String, muted: Boolean, loop: Boolean, onEnded: () -> Unit, onError: (String) -> Unit) {
    val ctx = LocalContext.current
    var granted by remember { mutableStateOf(false) }
    val player = remember(path) {
        granted = VideoBudget.acquire()
        if (!granted) null else ExoPlayer.Builder(ctx).build().apply {
            setMediaItem(MediaItem.fromUri(android.net.Uri.fromFile(File(path))))
            volume = if (muted) 0f else 1f
            repeatMode = if (loop) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
            addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) {
                    onError(when (error.errorCode) {
                        PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
                        PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED, PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES -> "이 기기에서 재생할 수 없는 영상 형식입니다 (H.264/AAC MP4 권장)"
                        else -> "영상 재생 실패: ${error.errorCodeName}"
                    })
                }
                override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED && !loop) onEnded() }
            })
            prepare(); playWhenReady = true
        }
    }
    DisposableEffect(player) { onDispose { player?.release(); if (granted) VideoBudget.release() } }
    if (player == null) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("동시 영상 수 제한 (정지 화면)", color = Color.Gray, fontSize = 11.sp) }; return }
    AndroidView(factory = { PlayerView(it).apply { useController = false; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM; this.player = player } }, modifier = Modifier.fillMaxSize())
}

@OptIn(UnstableApi::class)
@Composable
fun FullscreenPlayer(path: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    var err by remember { mutableStateOf<String?>(null) }
    val player = remember(path) {
        ExoPlayer.Builder(ctx).build().apply {
            setMediaItem(MediaItem.fromUri(android.net.Uri.fromFile(File(path))))
            addListener(object : Player.Listener { override fun onPlayerError(error: PlaybackException) { err = "재생 실패: ${error.errorCodeName}" } })
            prepare(); playWhenReady = true
        }
    }
    DisposableEffect(player) { onDispose { player.release() } }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(factory = { PlayerView(it).apply { this.player = player; useController = true } }, modifier = Modifier.fillMaxSize())
            err?.let { Text(it, Modifier.align(Alignment.Center), color = Color(0xFFF5B23C)) }
            IconButton(onClose, Modifier.align(Alignment.TopEnd).padding(16.dp)) { Icon(Icons.Filled.Close, "닫기", tint = Color.White) }
        }
    }
}

/** Muted looping background video for pages/ambient. */
@Composable
fun BackgroundVideo(path: String, visible: Boolean) {
    if (!visible) return
    InlinePlayer(path, muted = true, loop = true, onEnded = {}, onError = {})
}
