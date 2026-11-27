package com.tray.controldeck.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Keyboard
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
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
import com.tray.controldeck.DeckApp
import com.tray.controldeck.protocol.QrPayload
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

private val Bg = Color(0xFF0B0F18); private val Surface = Color(0xFF161C2A); private val Accent = Color(0xFF4F7EFF); private val Dim = Color(0xFF9AA6BD)

@Composable
fun PairingScreen(app: DeckApp, onOpenDiagnostics: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf("intro") } // intro|scan|manual|working
    var status by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) mode = "scan" else { error = "카메라 권한이 거부되었습니다. '수동 연결'로 연결할 수 있습니다."; mode = "manual" }
    }
    fun startPair(block: suspend () -> com.tray.controldeck.net.PairResult) {
        mode = "working"; error = null
        scope.launch {
            val r = block()
            if (!r.ok) { error = r.message ?: r.code; mode = "intro" }
        }
    }
    Column(Modifier.fillMaxSize().background(Bg).systemBarsPadding().padding(28.dp).verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("TRAY CONTROL DECK", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        Text("PC와 같은 Wi-Fi/LAN에서 직접 연결합니다 · 외부 서버·회원가입 없음", color = Dim, fontSize = 14.sp)
        Spacer(Modifier.height(24.dp))
        when (mode) {
            "intro" -> {
                Card(Modifier.widthIn(max = 640.dp).fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Surface)) {
                    Column(Modifier.padding(24.dp)) {
                        Text("처음 연결하기", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        Text("1. PC에서 TRAY Control Deck Studio → 연결 → 새 기기 연결을 엽니다.\n2. 아래 'QR 스캔'으로 화면의 QR 코드를 찍습니다 (120초 유효, 1회용).\n3. PC 화면에 표시되는 연결 요청을 '승인'합니다.\n이후에는 앱을 열면 자동으로 연결됩니다.", color = Dim, fontSize = 14.sp, lineHeight = 21.sp)
                        Spacer(Modifier.height(20.dp))
                        Row {
                            Button({ if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) mode = "scan" else permission.launch(Manifest.permission.CAMERA) }) {
                                Icon(Icons.Filled.QrCodeScanner, null); Spacer(Modifier.width(8.dp)); Text("QR 스캔")
                            }
                            Spacer(Modifier.width(12.dp))
                            OutlinedButton({ mode = "manual" }) { Icon(Icons.Filled.Keyboard, null); Spacer(Modifier.width(8.dp)); Text("수동 연결 (카메라 없이)") }
                        }
                        Spacer(Modifier.height(8.dp))
                        TextButton(onOpenDiagnostics) { Text("연결 문제 진단") }
                    }
                }
            }
            "scan" -> QrScanner(onResult = { text ->
                val qr = QrPayload.parse(text)
                if (qr == null) { error = "TRAY Control Deck QR 코드가 아닙니다"; mode = "intro" }
                else startPair { app.client.pair(qr) { status = it } }
            }, onCancel = { mode = "intro" })
            "manual" -> ManualForm(onCancel = { mode = "intro" }) { addr, port, fp, code -> startPair { app.client.pairManual(addr, port, fp, code) { status = it } } }
            "working" -> {
                CircularProgressIndicator(color = Accent)
                Spacer(Modifier.height(16.dp))
                Text(status ?: "연결 중…", color = Color.White, fontSize = 16.sp)
            }
        }
        error?.let { Spacer(Modifier.height(16.dp)); Text(it, color = Color(0xFFF5B23C), fontSize = 14.sp) }
    }
}

@Composable
private fun ManualForm(onCancel: () -> Unit, onSubmit: (String, Int, String, String) -> Unit) {
    var addr by remember { mutableStateOf("") }; var port by remember { mutableStateOf("43728") }
    var fp by remember { mutableStateOf("") }; var code by remember { mutableStateOf("") }
    Card(Modifier.widthIn(max = 640.dp).fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Surface)) {
        Column(Modifier.padding(24.dp)) {
            Text("수동 연결", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Text("PC Studio → 연결 → 새 기기 연결 → '수동 연결 정보'에 표시된 값을 입력합니다. IP만으로는 인증하지 않으며, 보안 지문으로 PC의 키를 확인합니다.", color = Dim, fontSize = 13.sp)
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(addr, { addr = it.trim() }, label = { Text("PC IP 주소 (예: 192.168.0.10)") }, singleLine = true, modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            OutlinedTextField(port, { port = it.filter(Char::isDigit) }, label = { Text("포트") }, singleLine = true, modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            OutlinedTextField(fp, { fp = it }, label = { Text("보안 지문 (26자)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(code, { code = it }, label = { Text("일회용 코드 (XXXXX-XXXXX)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(12.dp))
            Row {
                Button({ onSubmit(addr, port.toIntOrNull() ?: 43728, fp, code) }, enabled = addr.isNotBlank() && fp.length >= 20 && code.length >= 10) { Text("연결") }
                Spacer(Modifier.width(12.dp)); TextButton(onCancel) { Text("취소") }
            }
        }
    }
}

/** CameraX preview + ZXing QR decode on the luminance plane (no Google Play Services dependency). */
@Composable
private fun QrScanner(onResult: (String) -> Unit, onCancel: () -> Unit) {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var done by remember { mutableStateOf(false) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(Unit) { onDispose { executor.shutdown() } }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(420.dp).clip(RoundedCornerShape(24.dp)).border(2.dp, Accent, RoundedCornerShape(24.dp))) {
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
        }
        Spacer(Modifier.height(12.dp))
        Text("PC Studio의 QR 코드를 화면에 맞춰 주세요", color = Dim)
        TextButton(onCancel) { Text("취소") }
    }
}
