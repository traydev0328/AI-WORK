package dev.tray.aiworkstation.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import dev.tray.aiworkstation.AppContainer
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.theme.LocalAurora

@Composable
fun SetupScreen(c: AppContainer, onDone: () -> Unit) {
    val a = LocalAurora.current
    var server by remember { mutableStateOf(c.repo.serverUrl ?: "https://") }
    var key by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Column(Modifier.widthIn(max = 520.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.setup_subtitle), color = a.textSecondary, style = MaterialTheme.typography.bodyMedium)
            SectionCard(stringResource(R.string.setup_title)) {
                OutlinedTextField(server, { server = it.trim() }, label = { Text(stringResource(R.string.server_url)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(key, { key = it.trim() }, label = { Text(stringResource(R.string.owner_key)) }, singleLine = true, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                Text(stringResource(R.string.owner_key_hint), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                error?.let { Text(it, color = a.danger, style = MaterialTheme.typography.bodySmall) }
                ActionButton(stringResource(R.string.login), modifier = Modifier.fillMaxWidth(), enabled = server.length > 8 && key.startsWith("AIW_OWN_")) {
                    error = null
                    try { c.repo.login(server, key); key = ""; onDone() }
                    catch (e: ApiException) { error = "${e.code}: ${e.message}" }
                    catch (e: IllegalArgumentException) { error = e.message }
                }
            }
            Text(stringResource(R.string.setup_security_note), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
        }
    }
}
