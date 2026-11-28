package com.tray.controldeck.web

import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.concurrent.Executors

/** Full-screen QR scanner (CameraX preview + ZXing on the luminance plane; no Google Play Services needed). */
@Composable
fun QrScannerOverlay(onResult: (String) -> Unit, onCancel: () -> Unit) {
    val owner = LocalLifecycleOwner.current
    var done by remember { mutableStateOf(false) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(Unit) { onDispose { executor.shutdown() } }
    val scan by rememberInfiniteTransition(label = "scan").animateFloat(0f, 1f, infiniteRepeatable(tween(1800, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "y")
    val accent = Color(0xFF5B8CFF); val accent2 = Color(0xFF3FD6E0)
    Box(Modifier.fillMaxSize().background(Color(0xF0070A12))) {
        AndroidView(factory = { c ->
            val view = PreviewView(c)
            val future = ProcessCameraProvider.getInstance(c)
            future.addListener({
                val provider = future.get()
                val preview = Preview.Builder().build().also { it.surfaceProvider = view.surfaceProvider }
                val reader = MultiFormatReader().apply { setHints(mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE), DecodeHintType.TRY_HARDER to true)) }
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                analysis.setAnalyzer(executor) { img: ImageProxy ->
                    try {
                        if (!done) {
                            val plane = img.planes[0]; val buf = plane.buffer
                            val data = ByteArray(buf.remaining()).also { buf.get(it) }
                            val src = PlanarYUVLuminanceSource(data, plane.rowStride, img.height, 0, 0, img.width, img.height, false)
                            val text = try { reader.decodeWithState(BinaryBitmap(HybridBinarizer(src))).text } catch (_: Exception) { null } finally { reader.reset() }
                            if (text != null) { done = true; ContextCompat.getMainExecutor(c).execute { provider.unbindAll(); onResult(text) } }
                        }
                    } finally { img.close() }
                }
                try { provider.unbindAll(); provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis) }
                catch (_: Exception) { try { provider.bindToLifecycle(owner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysis) } catch (_: Exception) {} }
            }, ContextCompat.getMainExecutor(c))
            view
        }, modifier = Modifier.fillMaxSize())
        // viewfinder with animated corners + sweeping scan line
        Canvas(Modifier.fillMaxSize().graphicsLayer(compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.Offscreen)) {
            val side = size.minDimension * 0.62f
            val tl = Offset((size.width - side) / 2, (size.height - side) / 2)
            drawRect(Color(0x99070A12))
            drawRoundRect(Color.Transparent, tl, Size(side, side), CornerRadius(36f), blendMode = androidx.compose.ui.graphics.BlendMode.Clear)
            val l = side * 0.18f; val w = 10f
            for ((x, y, dx, dy) in listOf(listOf(0f, 0f, 1f, 1f), listOf(1f, 0f, -1f, 1f), listOf(0f, 1f, 1f, -1f), listOf(1f, 1f, -1f, -1f))) {
                val o = Offset(tl.x + x * side, tl.y + y * side)
                drawLine(accent2, o, o + Offset(dx * l, 0f), w, androidx.compose.ui.graphics.StrokeCap.Round)
                drawLine(accent2, o, o + Offset(0f, dy * l), w, androidx.compose.ui.graphics.StrokeCap.Round)
            }
            val y = tl.y + side * (0.08f + 0.84f * scan)
            drawRect(Brush.verticalGradient(listOf(Color.Transparent, accent.copy(alpha = .35f), Color.Transparent), y - 60f, y + 60f), Offset(tl.x + 20f, y - 60f), Size(side - 40f, 120f))
            drawLine(Brush.horizontalGradient(listOf(Color.Transparent, accent2, Color.Transparent), tl.x, tl.x + side), Offset(tl.x + 20f, y), Offset(tl.x + side - 20f, y), 4f)
            drawRoundRect(Color(0x33FFFFFF), tl, Size(side, side), CornerRadius(36f), style = Stroke(2f))
        }
        Column(Modifier.align(Alignment.BottomCenter).padding(bottom = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            BasicText("PC Studio의 QR 코드를 사각형 안에 맞춰 주세요", style = TextStyle(color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
            Spacer(Modifier.height(18.dp))
            Box(Modifier.clip(RoundedCornerShape(16.dp)).background(Color(0x33FFFFFF)).clickable(onClick = onCancel).padding(horizontal = 28.dp, vertical = 14.dp)) {
                BasicText("취소", style = TextStyle(color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold))
            }
        }
    }
}
